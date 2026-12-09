package com.parkio.gamification.infrastructure.lifecycle;

import com.parkio.gamification.infrastructure.persistence.SpotRejectionPenaltyRepositoryAdapter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Keeps {@code spot_rejection_penalties} bounded and makes waiting rows visible. Every row is
 * deleted once it is older than the inbox retention plus a margin: by then neither event of the
 * rejection can be redelivered without its inbox row, and a late applied rejection would only
 * recreate a row without an owner, which penalises no one. Rows that waited longer than
 * {@code waiting-alert-after} for parking-service are logged once per run; the same number is
 * the gauge {@code parkio.gamification.rejection.penalty.waiting.count}.
 */
@Component
public class SpotRejectionPenaltyHousekeeping {

    private static final Logger log = LoggerFactory.getLogger(SpotRejectionPenaltyHousekeeping.class);
    private static final int MAX_BATCHES_PER_RUN = 20;

    private final SpotRejectionPenaltyRepositoryAdapter rejections;
    private final Clock clock;
    private final boolean enabled;
    private final Duration retention;
    private final Duration waitingAlertAfter;
    private final int batchSize;

    public SpotRejectionPenaltyHousekeeping(
            SpotRejectionPenaltyRepositoryAdapter rejections, Clock clock,
            @Value("${parkio.lifecycle.retention.inbox-enabled:true}") boolean enabled,
            @Value("${parkio.lifecycle.retention.inbox-retention:P30D}") Duration inboxRetention,
            @Value("${parkio.gamification.rejection-penalty.retention-margin:P15D}") Duration retentionMargin,
            @Value("${parkio.gamification.rejection-penalty.waiting-alert-after:PT1H}") Duration waitingAlertAfter,
            @Value("${parkio.lifecycle.retention.batch-size:1000}") int batchSize) {
        this.rejections = rejections;
        this.clock = clock;
        this.enabled = enabled;
        this.retention = inboxRetention.plus(retentionMargin);
        this.waitingAlertAfter = waitingAlertAfter;
        this.batchSize = batchSize;
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void scheduledRun() {
        if (!enabled) {
            return;
        }
        try {
            run();
        } catch (RuntimeException e) {
            log.error("Rejection penalty housekeeping failed", e);
        }
    }

    /** Returns the number of rows deleted. */
    public int run() {
        Instant now = clock.instant();
        long waiting = waitingCount(now);
        if (waiting > 0) {
            log.warn("{} rejection penalties have waited longer than {} for parking-service's "
                    + "ParkingSpotRejectionApplied", waiting, waitingAlertAfter);
        }
        Instant cutoff = now.minus(retention);
        int total = 0;
        for (int batch = 0; batch < MAX_BATCHES_PER_RUN; batch++) {
            int deleted = rejections.deleteCreatedBefore(cutoff, batchSize);
            total += deleted;
            if (deleted < batchSize) {
                break;
            }
        }
        return total;
    }

    public long waitingCount(Instant now) {
        return rejections.countWaitingCreatedBefore(now.minus(waitingAlertAfter));
    }
}
