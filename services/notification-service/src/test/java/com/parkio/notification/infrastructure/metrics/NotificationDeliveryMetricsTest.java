package com.parkio.notification.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.notification.domain.DeliveryStatus;
import com.parkio.notification.infrastructure.persistence.jpa.NotificationDeliveryAttemptJpaRepository;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.ref.Reference;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

/** Verifies the per-status delivery gauges and how often they read the attempts table. */
class NotificationDeliveryMetricsTest {

    private static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");

    private final NotificationDeliveryAttemptJpaRepository attempts = mock(NotificationDeliveryAttemptJpaRepository.class);
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final MutableClock clock = new MutableClock();

    @Test
    void gaugesReflectPerStatusCounts() {
        when(attempts.countByStatus(DeliveryStatus.PENDING)).thenReturn(3L);
        when(attempts.countByStatusExcept(DeliveryStatus.PENDING)).thenReturn(List.of(
                new Object[] {DeliveryStatus.SENT, 40L}, new Object[] {DeliveryStatus.FAILED, 2L},
                new Object[] {DeliveryStatus.SKIPPED, 5L}));

        NotificationDeliveryMetrics metrics = new NotificationDeliveryMetrics(attempts, registry, clock,
                Duration.ofMinutes(1));
        try {
            assertThat(gauge("pending")).isEqualTo(3.0);
            assertThat(gauge("sent")).isEqualTo(40.0);
            assertThat(gauge("failed")).isEqualTo(2.0);
            assertThat(gauge("skipped")).isEqualTo(5.0);
        } finally {
            // Micrometer observes this object weakly; keep it alive through every gauge read.
            Reference.reachabilityFence(metrics);
        }
    }

    /** The terminal statuses fill the table; a scrape must not scan it once per status. */
    @Test
    void oneGroupedCountServesTheTerminalGaugesUntilTheRefreshIsDue() {
        when(attempts.countByStatusExcept(DeliveryStatus.PENDING))
                .thenReturn(List.<Object[]>of(new Object[] {DeliveryStatus.SENT, 40L}))
                .thenReturn(List.<Object[]>of(new Object[] {DeliveryStatus.SENT, 41L},
                        new Object[] {DeliveryStatus.FAILED, 1L}));

        NotificationDeliveryMetrics metrics = new NotificationDeliveryMetrics(attempts, registry, clock,
                Duration.ofMinutes(1));
        try {
            for (int scrape = 0; scrape < 4; scrape++) {
                assertThat(gauge("sent")).isEqualTo(40.0);
                assertThat(gauge("failed")).as("a status without rows").isZero();
                assertThat(gauge("skipped")).isZero();
                clock.now = clock.now.plusSeconds(15);
            }
            assertThat(gauge("sent")).isEqualTo(41.0);
            assertThat(gauge("failed")).isEqualTo(1.0);
        } finally {
            Reference.reachabilityFence(metrics);
        }
        verify(attempts, times(2)).countByStatusExcept(DeliveryStatus.PENDING);
        verify(attempts, never()).countByStatus(DeliveryStatus.SENT);
    }

    private double gauge(String status) {
        return registry.get("parkio.notification.delivery." + status + ".count").gauge().value();
    }

    private static final class MutableClock extends Clock {
        private Instant now = NOW;

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(java.time.ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
