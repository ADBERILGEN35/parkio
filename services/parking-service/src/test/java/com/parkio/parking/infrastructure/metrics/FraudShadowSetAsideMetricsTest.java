package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.parking.infrastructure.persistence.FraudShadowAttemptsAdapter;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.ref.Reference;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.Test;

class FraudShadowSetAsideMetricsTest {

    @Test
    void gaugeReportsTheSetAsideOutcomesAndQueriesAtMostOncePerMinute() {
        AtomicReference<Instant> now = new AtomicReference<>(Instant.parse("2026-12-09T10:00:00Z"));
        Clock clock = new Clock() {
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
                return now.get();
            }
        };
        FraudShadowAttemptsAdapter attempts = mock(FraudShadowAttemptsAdapter.class);
        when(attempts.countSetAside()).thenReturn(3L, 0L);
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        // Micrometer holds the source of a gauge weakly, so it must stay reachable until the last read.
        FraudShadowSetAsideMetrics metrics = new FraudShadowSetAsideMetrics(registry, attempts, clock);

        assertThat(registry.get(FraudShadowSetAsideMetrics.GAUGE).gauge().value()).isEqualTo(3.0);
        now.set(now.get().plusSeconds(59));
        assertThat(registry.get(FraudShadowSetAsideMetrics.GAUGE).gauge().value()).isEqualTo(3.0);
        now.set(now.get().plusSeconds(1));
        assertThat(registry.get(FraudShadowSetAsideMetrics.GAUGE).gauge().value()).isZero();
        verify(attempts, times(2)).countSetAside();
        Reference.reachabilityFence(metrics);
    }
}
