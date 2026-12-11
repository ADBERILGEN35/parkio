package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.application.port.ModerationMetricsPort;
import com.parkio.parking.application.port.ModerationMetricsPort.FailurePath;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.TimeUnit;
import org.springframework.stereotype.Component;

/**
 * Micrometer adapter for {@link ModerationMetricsPort} plus the moderation-backlog gauges,
 * exported at {@code /actuator/prometheus}.
 *
 * <p>The alerting-relevant series:
 *
 * <ul>
 *   <li>{@code parkio.parking.moderation.queue.latency} — submission to verdict.</li>
 *   <li>{@code parkio.parking.moderation.processing.duration} — verdict handling cost.</li>
 *   <li>{@code parkio.parking.moderation.retry.count} / {@code ...timeout.count} /
 *       {@code ...failed.count} — pipeline health. The failure counter is tagged with the
 *       {@code reason} and the {@code path} ({@code timeout_job} or {@code late_verdict}), and
 *       registered at zero for every pair at startup, so the {@code ParkioSpotReviewExpired}
 *       alert's {@code increase()} also sees the first failure of a process.</li>
 *   <li>{@code parkio.parking.moderation.pending.count} and
 *       {@code parkio.parking.moderation.pending.oldest.seconds} — backlog depth and the
 *       worst time-spent-in-review, the leading indicator of a stalled pipeline.</li>
 *   <li>{@code parkio.parking.moderation.overdue.count} — spots still pending more than
 *       {@link #OVERDUE_GRACE} past {@code max-publishable-age}, which the moderation timeout
 *       job should already have failed. Read from the database, not from the job, so it keeps
 *       rising when the job has stopped or skips a spot it cannot process
 *       ({@code ParkioSpotReviewOverdue} alert, #807).</li>
 *   <li>{@code parkio.parking.moderation.timeout.job.skipped.count} — spots the timeout job
 *       could not process (load or transition failure) and left pending; the rest of the
 *       batch went on.</li>
 *   <li>{@code parkio.parking.expiry.job.skipped.count} — elapsed spots the expiry job could
 *       not expire (load or transition failure) and left as they were; the rest of the batch
 *       went on (#816).</li>
 *   <li>{@code parkio.parking.expired_before_approved.count} — <strong>must stay zero</strong>.
 *       Exported both as a live counter (something just went wrong) and as a gauge over
 *       stored rows (something went wrong at some point), so a regression is visible even
 *       if it happened before the current process started.</li>
 * </ul>
 */
@Component
public class ModerationLifecycleMetrics implements ModerationMetricsPort {

    static final String OVERDUE_GAUGE = "parkio.parking.moderation.overdue.count";
    static final String FAILED_COUNTER = "parkio.parking.moderation.failed.count";
    static final String TIMEOUT_SKIPPED_COUNTER = "parkio.parking.moderation.timeout.job.skipped.count";
    static final String EXPIRY_SKIPPED_COUNTER = "parkio.parking.expiry.job.skipped.count";

    /**
     * How far past {@code max-publishable-age} a still-pending spot must be before it counts
     * as overdue: five ticks of the timeout job's default 60 s delay, so a spot the job is
     * about to fail never shows up.
     */
    static final Duration OVERDUE_GRACE = Duration.ofMinutes(5);

    /** The overdue gauge runs at most one count query per this interval, however often it is scraped. */
    static final Duration OVERDUE_CACHE_TTL = Duration.ofSeconds(60);

    private static final Set<ParkingSpotStatus> PENDING = EnumSet.of(
            ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotStatus.PENDING_REVIEW);

    /** Every reason and path a spot moves to {@code REVIEW_FAILED} by today; their counters start at zero. */
    private static final Map<String, List<FailurePath>> FAILURE_PATHS = Map.of(
            ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED, List.of(FailurePath.TIMEOUT_JOB),
            ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION,
            List.of(FailurePath.TIMEOUT_JOB, FailurePath.LATE_VERDICT));

    private final MeterRegistry registry;
    private final ParkingSpotJpaRepository spots;
    private final ParkingSpotStatusCounts counts;
    private final Clock clock;
    private final ModerationPolicy moderationPolicy;
    private final Counter expiredBeforeApprovedCounter;
    private final Counter timeoutSkippedCounter;
    private final Counter expirySkippedCounter;

    private Instant overdueCountedAt;
    private long lastOverdueCount;

    public ModerationLifecycleMetrics(
            MeterRegistry registry, ParkingSpotJpaRepository spots, ParkingSpotStatusCounts counts, Clock clock,
            ModerationPolicy moderationPolicy) {
        this.registry = registry;
        this.spots = spots;
        this.counts = counts;
        this.clock = clock;
        this.moderationPolicy = moderationPolicy;
        this.expiredBeforeApprovedCounter = Counter.builder("parkio.parking.expired_before_approved.count")
                .description("Spots expired without ever being published — invariant violation, must stay 0")
                .register(registry);
        FAILURE_PATHS.forEach((reason, paths) -> paths.forEach(path -> failureCounter(reason, path)));
        this.timeoutSkippedCounter = Counter.builder(TIMEOUT_SKIPPED_COUNTER)
                .description("Spots the moderation timeout job could not process and left pending")
                .register(registry);
        this.expirySkippedCounter = Counter.builder(EXPIRY_SKIPPED_COUNTER)
                .description("Elapsed spots the expiry job could not expire and left as they were")
                .register(registry);

        // The status counts come from one cached read shared with ParkingSpotMetrics.
        Gauge.builder("parkio.parking.moderation.pending.count", this,
                        m -> m.counts.count(ParkingSpotStatus.PENDING_VALIDATION)
                                + m.counts.count(ParkingSpotStatus.PENDING_REVIEW))
                .description("Spots currently awaiting a moderation verdict")
                .register(registry);
        Gauge.builder("parkio.parking.moderation.pending_review.count", this,
                        m -> m.counts.count(ParkingSpotStatus.PENDING_REVIEW))
                .description("Spots currently awaiting a human moderation decision")
                .register(registry);
        Gauge.builder("parkio.parking.moderation.pending.oldest.seconds", this,
                        ModerationLifecycleMetrics::oldestPendingAgeSeconds)
                .description("Age of the longest-waiting spot still in moderation")
                .baseUnit("seconds")
                .register(registry);
        Gauge.builder(OVERDUE_GAUGE, this, ModerationLifecycleMetrics::overdueCount)
                .description("Spots still pending moderation more than " + OVERDUE_GRACE.toMinutes()
                        + "m past max-publishable-age, which the moderation timeout job should already have failed")
                .register(registry);
        Gauge.builder("parkio.parking.moderation.review_failed.count", this,
                        m -> m.counts.count(ParkingSpotStatus.REVIEW_FAILED))
                .description("Spots in the terminal REVIEW_FAILED state")
                .register(registry);
        Gauge.builder("parkio.parking.expired_before_approved.total", this,
                        m -> m.counts.expiredNeverActivated())
                .description("Stored spots expired without ever being published — must stay 0")
                .register(registry);
    }

    @Override
    public void recordQueueLatency(Duration latency, ParkingSpotStatus outcome) {
        Timer.builder("parkio.parking.moderation.queue.latency")
                .description("Time from spot submission to the moderation verdict being applied")
                .tag("outcome", outcome.name())
                .register(registry)
                .record(latency.toNanos(), TimeUnit.NANOSECONDS);
    }

    @Override
    public void recordProcessingDuration(Duration duration, String outcome) {
        Timer.builder("parkio.parking.moderation.processing.duration")
                .description("Time spent applying one moderation verdict")
                .tag("outcome", outcome)
                .register(registry)
                .record(duration.toNanos(), TimeUnit.NANOSECONDS);
    }

    @Override
    public void recordRetry(int attempt) {
        Counter.builder("parkio.parking.moderation.retry.count")
                .description("Bounded AI publication-gate retries requested for overdue spots")
                .tag("attempt", Integer.toString(attempt))
                .register(registry)
                .increment();
    }

    @Override
    public void recordTimeout(ParkingSpotStatus pendingStatus) {
        Counter.builder("parkio.parking.moderation.timeout.count")
                .description("Moderation deadlines elapsed while a spot was still pending")
                .tag("status", pendingStatus.name())
                .register(registry)
                .increment();
    }

    @Override
    public void recordTimeoutSkipped() {
        timeoutSkippedCounter.increment();
    }

    @Override
    public void recordExpirySkipped() {
        expirySkippedCounter.increment();
    }

    @Override
    public void recordModerationFailure(String reason, FailurePath path) {
        failureCounter(reason, path).increment();
    }

    @Override
    public void recordReviewSlaBreach(Duration queueLatencyBeforeBreach) {
        Counter.builder("parkio.parking.moderation.review_sla_breach.count")
                .description("Human review SLA elapsed while the spot could still be published")
                .register(registry)
                .increment();
        Timer.builder("parkio.parking.moderation.review_sla_breach.queue_latency")
                .description("Queue latency when the human review SLA first breached")
                .register(registry)
                .record(queueLatencyBeforeBreach.toNanos(), TimeUnit.NANOSECONDS);
    }

    @Override
    public void recordExpiredBeforeApproved() {
        expiredBeforeApprovedCounter.increment();
    }

    private double oldestPendingAgeSeconds() {
        Instant oldest = spots.findOldestPendingCreatedAt(PENDING);
        return oldest == null ? 0.0 : Math.max(0.0, Duration.between(oldest, clock.instant()).toSeconds());
    }

    /**
     * Pending spots submitted at or before {@code now - max-publishable-age - OVERDUE_GRACE}.
     * Counted from stored rows, so the value does not depend on the timeout job running; the
     * count is reused for {@link #OVERDUE_CACHE_TTL}. A failed query is not cached: the gauge
     * reports it like any other gauge, and the next scrape queries again.
     */
    private synchronized double overdueCount() {
        Instant now = clock.instant();
        if (overdueCountedAt == null || !now.isBefore(overdueCountedAt.plus(OVERDUE_CACHE_TTL))) {
            Instant cutoff = moderationPolicy.unpublishableCreatedAtOrBefore(now).minus(OVERDUE_GRACE);
            lastOverdueCount = spots.countByStatusInAndCreatedAtLessThanEqual(PENDING, cutoff);
            overdueCountedAt = now;
        }
        return lastOverdueCount;
    }

    private Counter failureCounter(String reason, FailurePath path) {
        return Counter.builder(FAILED_COUNTER)
                .description("Spots moved to the terminal REVIEW_FAILED state")
                .tag("reason", reason)
                .tag("path", pathTag(path))
                .register(registry);
    }

    /** {@code timeout_job} or {@code late_verdict}: the failure counter's {@code path} tag. */
    static String pathTag(FailurePath path) {
        return path.name().toLowerCase(Locale.ROOT);
    }
}
