package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.port.ExposureShadowObserverPort;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;

class ExposureShadowOrchestratorTest {

    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-07-28T10:00:00Z"), ZoneOffset.UTC);

    /**
     * One busy area is one location band with one radius and limit: the share has to hold inside it.
     * 700 to 1300 is ten standard deviations around 10 % of 10,000 draws.
     */
    @Test
    void samplesTheConfiguredShareOfTheRequestsOfOneArea() {
        CountingObserver observer = new CountingObserver();
        ExposureShadowOrchestrator orchestrator = orchestrator(observer, 10);

        for (int i = 0; i < 10_000; i++) {
            orchestrator.maybeEvaluateNearbySearch(List.of(), 41.0, 29.0, 1_500, 20, false);
        }

        assertThat(observer.sampled).isBetween(700, 1_300);
        assertThat(observer.sampled + observer.skipped).isEqualTo(10_000);
    }

    @Test
    void theEndsOfTheShareAreExact() {
        CountingObserver none = new CountingObserver();
        CountingObserver all = new CountingObserver();
        for (int i = 0; i < 200; i++) {
            orchestrator(none, 0).maybeEvaluateNearbySearch(List.of(), 41.0, 29.0, 1_500, 20, false);
            orchestrator(all, 100).maybeEvaluateNearbySearch(List.of(), 41.0, 29.0, 1_500, 20, false);
        }
        assertThat(none.sampled).isZero();
        assertThat(all.sampled).isEqualTo(200);
    }

    private static ExposureShadowOrchestrator orchestrator(CountingObserver observer, int samplePercent) {
        return new ExposureShadowOrchestrator(
                new ExposureShadowSettings(true, samplePercent, 25),
                new ExposureShadowApplicationService(observer, CLOCK),
                observer);
    }

    private static final class CountingObserver implements ExposureShadowObserverPort {
        private int sampled;
        private int skipped;

        @Override
        public void recordRequestSampled() {
            sampled++;
        }

        @Override
        public void recordRequestSkipped(String reason) {
            skipped++;
        }
    }
}
