package com.parkio.parking.infrastructure.metrics;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class MunicipalOccupancyRetentionMetricsTest {

    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final MunicipalOccupancyRetentionMetrics metrics = new MunicipalOccupancyRetentionMetrics(registry);

    @BeforeEach
    void register() {
        metrics.register();
    }

    @Test
    void aRunThatStoppedWithRowsLeftRaisesItsGaugeAndLeavesTheLastSuccessWhereItWas() {
        assertThat(gauge("stopped_with_rows_left")).isZero();
        metrics.recordSuccess(10, 50, Instant.ofEpochSecond(1_000));
        assertThat(gauge("stopped_with_rows_left")).isZero();

        metrics.recordStoppedWithRowsLeft(3_000, 1_800_000);

        assertThat(gauge("stopped_with_rows_left")).isEqualTo(1);
        assertThat(gauge("last_success_unixtime")).isEqualTo(1_000);
        assertThat(gauge("last_deleted_rows")).isEqualTo(3_000);
        assertThat(gauge("last_duration_ms")).isEqualTo(1_800_000);
        assertThat(registry.get("parkio.municipal.occupancy.retention.deleted_rows").counter().count())
                .isEqualTo(3_010);
    }

    @Test
    void onlyAFinishedRunLowersTheGauge() {
        metrics.recordStoppedWithRowsLeft(3_000, 1_800_000);

        metrics.recordSkipped("backup_complete_stale");
        metrics.recordFailure();
        assertThat(gauge("stopped_with_rows_left")).isEqualTo(1);

        metrics.recordSuccess(0, 5, Instant.ofEpochSecond(2_000));
        assertThat(gauge("stopped_with_rows_left")).isZero();
    }

    private double gauge(String name) {
        return registry.get("parkio.municipal.occupancy.retention." + name).gauge().value();
    }
}
