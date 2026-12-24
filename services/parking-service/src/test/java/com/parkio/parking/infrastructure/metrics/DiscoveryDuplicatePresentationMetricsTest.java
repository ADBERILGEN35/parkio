package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.ApplyResult;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Count;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Event;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

class DiscoveryDuplicatePresentationMetricsTest {
    @Test
    void everyPairOfSourcesIsCountedUnderItsOwnName() {
        var registry = new SimpleMeterRegistry();

        new DiscoveryDuplicatePresentationMetrics(registry).record(new ApplyResult<>(List.of(), 9, Map.of(
                new Count("IZUM_OSM", Event.SUPPRESSED), 1,
                new Count("IZELMAN_OSM", Event.SUPPRESSED), 2,
                new Count("IZELMAN_OSM", Event.HARD_CONFLICT), 3), false));

        assertThat(count(registry, "none", "considered")).isEqualTo(9);
        assertThat(count(registry, "IZUM_OSM", "suppressed")).isEqualTo(1);
        assertThat(count(registry, "IZELMAN_OSM", "suppressed")).isEqualTo(2);
        assertThat(count(registry, "IZELMAN_OSM", "hard_conflict_vetoes")).isEqualTo(3);
    }

    private static double count(SimpleMeterRegistry registry, String pair, String outcome) {
        return registry.get("parkio.municipal.discovery.duplicate_presentation")
                .tag("source_family_pair", pair).tag("outcome", outcome).counter().count();
    }
}
