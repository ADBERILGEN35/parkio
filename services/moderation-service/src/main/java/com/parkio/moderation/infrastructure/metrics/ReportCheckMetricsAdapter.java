package com.parkio.moderation.infrastructure.metrics;

import com.parkio.moderation.application.port.ReportCheckMetrics;
import com.parkio.moderation.application.port.SpotSubmitterCheck;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.EnumMap;
import java.util.Map;
import org.springframework.stereotype.Component;

/**
 * {@code parkio.moderation.report.unchecked}, tagged {@code failure} with the
 * {@link SpotSubmitterCheck.FailureKind}: one series per kind, never more.
 */
@Component
public class ReportCheckMetricsAdapter implements ReportCheckMetrics {

    static final String METRIC = "parkio.moderation.report.unchecked";

    private final Map<SpotSubmitterCheck.FailureKind, Counter> counters =
            new EnumMap<>(SpotSubmitterCheck.FailureKind.class);

    public ReportCheckMetricsAdapter(MeterRegistry registry) {
        for (SpotSubmitterCheck.FailureKind kind : SpotSubmitterCheck.FailureKind.values()) {
            counters.put(kind, Counter.builder(METRIC)
                    .description("Spot reports accepted without parking-service's existence and submitter check")
                    .tag("failure", kind.name())
                    .register(registry));
        }
    }

    @Override
    public void reportAcceptedUnchecked(SpotSubmitterCheck.FailureKind kind) {
        counters.get(kind).increment();
    }
}
