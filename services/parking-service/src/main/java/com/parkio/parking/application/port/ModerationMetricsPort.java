package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpotStatus;
import java.time.Duration;

/**
 * Observability port for the moderation lifecycle. Keeps the application service free of
 * Micrometer types (ai-context/01); the adapter in {@code infrastructure.metrics} exports
 * these to {@code /actuator/prometheus}.
 */
public interface ModerationMetricsPort {

    /**
     * How long a spot waited between submission and the verdict being applied — the
     * end-to-end moderation queue latency the user actually experiences.
     */
    void recordQueueLatency(Duration latency, ParkingSpotStatus outcome);

    /** Wall-clock time spent applying one moderation verdict inside this service. */
    void recordProcessingDuration(Duration duration, String outcome);

    /** A bounded AI publication-gate retry was requested for a spot. */
    void recordRetry(int attempt);

    /** A spot's moderation deadline elapsed (whether or not a retry remained). */
    void recordTimeout(ParkingSpotStatus pendingStatus);

    /**
     * The moderation timeout job could not process one spot of its batch: the spot could not
     * be loaded, or its transition failed. That spot stays pending; the rest of the batch
     * goes on.
     */
    void recordTimeoutSkipped();

    /**
     * The expiry job could not expire one elapsed spot of its batch: the spot could not be
     * loaded, or its transition failed. That spot stays as it was; the rest of the batch goes on
     * (#816).
     */
    void recordExpirySkipped();

    /** A spot reached the terminal {@code REVIEW_FAILED} state, with {@code reason}, through {@code path}. */
    void recordModerationFailure(String reason, FailurePath path);

    /**
     * Human review SLA elapsed while the spot could still be published. The review goes on
     * until {@code max-publishable-age}, where the spot fails instead.
     */
    void recordReviewSlaBreach(Duration queueLatencyBeforeBreach);

    /**
     * A spot was expired without ever having been published. This must never happen — it
     * is the exact defect this lifecycle exists to prevent — so the counter is an
     * invariant alarm, not a routine measurement.
     */
    void recordExpiredBeforeApproved();

    /**
     * How a spot reached {@code REVIEW_FAILED}. {@code STALE_BEFORE_PUBLICATION} covers both
     * paths: a spot nobody answered in time, and a verdict that came too late.
     */
    enum FailurePath {
        /**
         * The moderation timeout job: the spot was still pending at {@code max-publishable-age},
         * or its AI-gate retries ran out.
         */
        TIMEOUT_JOB,
        /** A verdict that arrived at or after {@code max-publishable-age}, before the job failed the spot. */
        LATE_VERDICT
    }
}
