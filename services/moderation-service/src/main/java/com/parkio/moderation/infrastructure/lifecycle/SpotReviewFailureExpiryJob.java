package com.parkio.moderation.infrastructure.lifecycle;

import com.parkio.moderation.application.ModerationApplicationService;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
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
 * (#814) that {@code ParkingSpotReviewFailed} did not close when it arrived. A safety net: the
 * handler closes the case itself, and so does the one-time re-emission of the failures from
 * before moderation-service consumed the event (spot moderation runbook). The job catches any
 * case that a gap still left open.
 *
 * <p>Each spot is closed in its own transaction under the spot's lock, so one failing spot does
 * not hold back the rest, and a run on another instance only finds nothing left to close. A spot
 * that fails to close is logged with its exception and counted in
 * {@code parkio.moderation.review.failure.expiry.failed}; it is tried again on the next pass.
 */
@Component
@ConditionalOnProperty(prefix = "parkio.moderation.review-failure-expiry", name = "enabled",
        havingValue = "true", matchIfMissing = true)
public class SpotReviewFailureExpiryJob {

    private static final Logger log = LoggerFactory.getLogger(SpotReviewFailureExpiryJob.class);

    private final ModerationApplicationService moderationService;
    private final int batchSize;
    private final Counter closedCounter;
    private final Counter failedCounter;

    public SpotReviewFailureExpiryJob(
            ModerationApplicationService moderationService,
            MeterRegistry registry,
            @Value("${parkio.moderation.review-failure-expiry.batch-size:200}") int batchSize) {
        this.moderationService = moderationService;
        this.batchSize = batchSize;
        this.closedCounter = Counter.builder("parkio.moderation.review.failure.expiry.closed")
                .description("Open cases of spots whose review failed that the expiry job closed as EXPIRED")
                .register(registry);
        this.failedCounter = Counter.builder("parkio.moderation.review.failure.expiry.failed")
                .description("Spots whose review failed that the expiry job could not close (retried next pass)")
                .register(registry);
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
        int failed = 0;
        for (UUID spot : spots) {
            try {
                if (moderationService.expireOpenCaseOfFailedSpot(spot)) {
                    closed++;
                    closedCounter.increment();
                }
            } catch (RuntimeException ex) {
                failed++;
                failedCounter.increment();
                log.warn("Could not close the open case of a spot whose review failed spotId={}; "
                        + "the next pass tries again", spot, ex);
            }
        }
        if (closed > 0 || failed > 0) {
            log.info("Closed open cases of spots whose review failed closed={} failed={} found={}",
                    closed, failed, spots.size());
        }
        return closed;
    }
}
