package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.stereotype.Component;

/**
 * Bounded internal metrics for DATA-WP-07 nearby duplicate presentation.
 * Labels never include facility ID, name, address, coordinates, or request ID.
 */
@Component
public class DiscoveryDuplicatePresentationMetrics {
    private final MeterRegistry registry;

    public DiscoveryDuplicatePresentationMetrics(MeterRegistry registry) {
        this.registry = registry;
    }

    public void record(DiscoveryDuplicatePresentationPolicy.ApplyResult<?> result) {
        if (result == null) {
            return;
        }
        increment("considered", result.considered(), "none", "considered");
        result.counts().forEach((count, amount) -> {
            String pair = count.sourceFamilyPair();
            switch (count.event()) {
                case STRONG_DUPLICATE -> increment("strong_duplicates", amount, pair, "presentation_duplicate");
                case SUPPRESSED -> increment("suppressed", amount, pair, "suppressed");
                case HARD_CONFLICT -> increment("hard_conflict_vetoes", amount, pair, "hard_conflict");
                case DISTANCE_ONLY -> increment("distance_only_rejected", amount, pair, "distance_only");
                case NAME_ONLY -> increment("name_only_rejected", amount, pair, "name_only");
            }
        });
        if (result.overfetchExhausted()) {
            increment("overfetch_exhausted", 1, "none", "overfetch_exhausted");
        }
    }

    private void increment(String outcome, int amount, String pair, String reason) {
        if (amount <= 0) {
            return;
        }
        registry.counter(
                        "parkio.municipal.discovery.duplicate_presentation",
                        "source_family_pair", pair,
                        "outcome", outcome,
                        "reason_category", reason,
                        "policy_version", DiscoveryDuplicatePresentationPolicy.POLICY_VERSION)
                .increment(amount);
    }
}
