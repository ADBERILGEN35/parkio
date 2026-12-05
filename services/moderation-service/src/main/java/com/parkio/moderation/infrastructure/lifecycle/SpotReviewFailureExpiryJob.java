package com.parkio.moderation.infrastructure.lifecycle;

import com.parkio.moderation.application.ModerationApplicationService;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Closes, as {@code EXPIRED}, the open case of every spot whose review failed in parking-service
 * (#814). {@code ParkingSpotReviewFailed} closes the case when it arrives. This job closes the
 * cases of failures recorded any other way: the one-off import of the spots that failed before
 * moderation-service consumed the event (spot moderation runbook). It also catches any case that
 * an earlier gap left open.
 *
 * <p>Each spot is closed in its own transaction under the spot's lock, so one failing spot does
 * not hold back the rest, and a run on another instance only finds nothing left to close.
 */
@Component
@ConditionalOnProperty(prefix = "parkio.moderation.review-failure-expiry", name = "enabled",
        havingValue = "true", matchIfMissing = true)
public class SpotReviewFailureExpiryJob {

    private static final Logger log = LoggerFactory.getLogger(SpotReviewFailureExpiryJob.class);

    private final ModerationApplicationService moderationService;
    private final int batchSize;

    public SpotReviewFailureExpiryJob(
            ModerationApplicationService moderationService,
            @Value("${parkio.moderation.review-failure-expiry.batch-size:200}") int batchSize) {
        this.moderationService = moderationService;
        this.batchSize = batchSize;
    }

    @Scheduled(initialDelayString = "${parkio.moderation.review-failure-expiry.initial-delay-ms:60000}",
            fixedDelayString = "${parkio.moderation.review-failure-expiry.fixed-delay-ms:900000}")
    public void run() {
        expireOpenCases();
    }

    /** One pass: closes up to {@code batch-size} open cases of failed spots. Returns how many it closed. */
    public int expireOpenCases() {
        List<UUID> spots = moderationService.findFailedSpotsWithAnOpenCase(batchSize);
        int closed = 0;
        for (UUID spot : spots) {
            try {
                if (moderationService.expireOpenCaseOfFailedSpot(spot)) {
                    closed++;
                }
            } catch (RuntimeException ex) {
                log.warn("Could not close the open case of a spot whose review failed spotId={} error={}",
                        spot, ex.getClass().getSimpleName());
            }
        }
        if (closed > 0) {
            log.info("Closed open cases of spots whose review failed closed={} found={}", closed, spots.size());
        }
        return closed;
    }
}
