package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.ModerationMetricsPort.FailurePath;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.List;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * The overdue gauge behind {@code ParkioSpotReviewOverdue}, the failure counter behind
 * {@code ParkioSpotReviewExpired}, and the counter of spots the timeout job skipped (#807).
 */
class ModerationLifecycleMetricsTest {

    private static final Instant NOW = Instant.parse("2026-12-02T12:00:00Z");
    private static final String STALE = ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION;
    private static final ModerationPolicy POLICY = new ModerationPolicy(
            Duration.ofMinutes(10), Duration.ofMinutes(2), Duration.ofMinutes(1), 3,
            Duration.ofMinutes(15), Duration.ofMinutes(30));
    /** max-publishable-age (30m) plus the 5m grace. */
    private static final Duration OVERDUE_AGE = Duration.ofMinutes(35);

    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final ParkingSpotJpaRepository spots = mock(ParkingSpotJpaRepository.class);
    private final MutableClock clock = new MutableClock(NOW);
    /** Submission times of the pending spots the stubbed count query sees. */
    private final List<Instant> pendingCreatedAt = new ArrayList<>();
    /** Held strongly: Micrometer gauges keep only a weak reference to their state object. */
    private ModerationLifecycleMetrics metrics;

    @BeforeEach
    void setUp() {
        when(spots.countByStatusInAndCreatedAtLessThanEqual(anyCollection(), any(Instant.class)))
                .thenAnswer(invocation -> {
                    Instant cutoff = invocation.getArgument(1);
                    return pendingCreatedAt.stream().filter(createdAt -> !createdAt.isAfter(cutoff)).count();
                });
        metrics = new ModerationLifecycleMetrics(registry, spots, mock(ParkingSpotStatusCounts.class), clock, POLICY);
    }

    @Test
    @SuppressWarnings("unchecked")
    void overdueGaugeCountsPendingSpotsFiveMinutesPastMaxPublishableAge() {
        pendingCreatedAt.add(NOW.minus(OVERDUE_AGE));
        pendingCreatedAt.add(NOW.minus(OVERDUE_AGE).plusSeconds(1));
        pendingCreatedAt.add(NOW.minus(Duration.ofDays(72)));

        assertThat(overdue()).isEqualTo(2.0);

        ArgumentCaptor<Collection<ParkingSpotStatus>> statuses = ArgumentCaptor.forClass(Collection.class);
        ArgumentCaptor<Instant> cutoff = ArgumentCaptor.forClass(Instant.class);
        verify(spots).countByStatusInAndCreatedAtLessThanEqual(statuses.capture(), cutoff.capture());
        assertThat(statuses.getValue())
                .containsExactlyInAnyOrder(ParkingSpotStatus.PENDING_VALIDATION, ParkingSpotStatus.PENDING_REVIEW);
        assertThat(cutoff.getValue()).isEqualTo(NOW.minus(OVERDUE_AGE));
    }

    @Test
    void overdueGaugeQueriesTheDatabaseAtMostOncePerMinute() {
        verifyNoInteractions(spots);
        pendingCreatedAt.add(NOW.minus(Duration.ofHours(1)));
        assertThat(overdue()).isEqualTo(1.0);

        pendingCreatedAt.add(NOW.minus(Duration.ofHours(2)));
        clock.advance(Duration.ofSeconds(30));
        assertThat(overdue()).isEqualTo(1.0);
        clock.advance(Duration.ofSeconds(29));
        assertThat(overdue()).isEqualTo(1.0);
        verify(spots, times(1)).countByStatusInAndCreatedAtLessThanEqual(anyCollection(), any(Instant.class));

        clock.advance(Duration.ofSeconds(1));
        assertThat(overdue()).isEqualTo(2.0);
        verify(spots, times(2)).countByStatusInAndCreatedAtLessThanEqual(anyCollection(), any(Instant.class));
    }

    @Test
    void overdueGaugeRisesFromStoredRowsAloneWhenNothingFailsTheSpot() {
        // Nobody reviews this spot and no timeout job fails it: only time passes.
        pendingCreatedAt.add(NOW);
        assertThat(overdue()).isZero();

        clock.advance(OVERDUE_AGE.minusMinutes(1));
        assertThat(overdue()).isZero();

        clock.advance(Duration.ofMinutes(1));
        assertThat(overdue()).isEqualTo(1.0);

        clock.advance(Duration.ofDays(30));
        assertThat(overdue()).isEqualTo(1.0);
    }

    @Test
    void failureCountersStartAtZeroForEveryReasonAndPath() {
        assertThat(failures(STALE, "timeout_job")).isZero();
        assertThat(failures(STALE, "late_verdict")).isZero();
        assertThat(failures(ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED, "timeout_job")).isZero();

        metrics.recordModerationFailure(STALE, FailurePath.TIMEOUT_JOB);
        metrics.recordModerationFailure(STALE, FailurePath.LATE_VERDICT);
        metrics.recordModerationFailure(STALE, FailurePath.LATE_VERDICT);

        assertThat(failures(STALE, "timeout_job")).isEqualTo(1.0);
        assertThat(failures(STALE, "late_verdict")).isEqualTo(2.0);
        assertThat(failures(ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED, "timeout_job")).isZero();
        assertThat(registry.find(ModerationLifecycleMetrics.FAILED_COUNTER).counters()).hasSize(3);
    }

    @Test
    void skippedSpotCounterStartsAtZeroAndCountsEverySkip() {
        assertThat(skipped()).isZero();

        metrics.recordTimeoutSkipped();
        metrics.recordTimeoutSkipped();

        assertThat(skipped()).isEqualTo(2.0);
    }

    @Test
    void expirySkippedCounterStartsAtZeroAndCountsOnlyExpirySkips() {
        assertThat(expirySkipped()).isZero();

        metrics.recordExpirySkipped();
        metrics.recordExpirySkipped();
        metrics.recordExpirySkipped();
        metrics.recordTimeoutSkipped();

        assertThat(expirySkipped()).isEqualTo(3.0);
        assertThat(skipped()).isEqualTo(1.0);
    }

    private double overdue() {
        return registry.get(ModerationLifecycleMetrics.OVERDUE_GAUGE).gauge().value();
    }

    private double skipped() {
        return registry.get(ModerationLifecycleMetrics.TIMEOUT_SKIPPED_COUNTER).counter().count();
    }

    private double expirySkipped() {
        return registry.get(ModerationLifecycleMetrics.EXPIRY_SKIPPED_COUNTER).counter().count();
    }

    private double failures(String reason, String path) {
        return registry.get(ModerationLifecycleMetrics.FAILED_COUNTER)
                .tag("reason", reason)
                .tag("path", path)
                .counter()
                .count();
    }

    private static final class MutableClock extends Clock {

        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration duration) {
            now = now.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
