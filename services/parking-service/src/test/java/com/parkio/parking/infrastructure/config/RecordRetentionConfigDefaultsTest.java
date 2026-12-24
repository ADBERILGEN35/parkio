package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.core.env.MutablePropertySources;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/**
 * The record retention jobs start in dry run with the decided periods (decision audit and outcome history
 * a year, calibration half a year), and each switch is reachable from the environment the production
 * Compose file sets.
 */
class RecordRetentionConfigDefaultsTest {

    @Test
    void everyJobStartsInDryRunWithItsPeriod() {
        StandardEnvironment env = environment(Map.of());
        Map<String, String> periods = Map.of(
                "outcome-trigger-retention", "P30D",
                "municipal-sync-run-retention", "P30D",
                "outbox-deadletter-retention", "P30D",
                "decision-audit-retention", "P365D",
                "outcome-history-retention", "P365D",
                "calibration-retention", "P180D");
        periods.forEach((job, period) -> {
            String prefix = "parkio.lifecycle." + job + ".";
            assertThat(env.getProperty(prefix + "enabled")).as(job).isEqualTo("true");
            assertThat(env.getProperty(prefix + "dry-run")).as(job).isEqualTo("true");
            assertThat(env.getProperty(prefix + "retention")).as(job).isEqualTo(period);
            // The outcome retention counts whole spots, the others rows.
            assertThat(env.getProperty(prefix + "batch-size")).as(job)
                    .isEqualTo("outcome-history-retention".equals(job) ? "500" : "5000");
        });
        assertThat(env.getProperty("parkio.lifecycle.retention.max-batches-per-run")).isEqualTo("20");
    }

    @Test
    void aCleanUpOfTheMunicipalReadingsMayTakeHalfAnHourUnlessTheOperatorSaysOtherwise() {
        String maxRun = "parkio.lifecycle.municipal-occupancy-retention.max-run";
        assertThat(environment(Map.of()).getProperty(maxRun)).isEqualTo("PT30M");
        assertThat(environment(Map.of("PARKIO_MUNICIPAL_OCCUPANCY_RETENTION_MAX_RUN", "PT5M")).getProperty(maxRun))
                .isEqualTo("PT5M");
    }

    @Test
    void endedSpotsAreKeptAYearAndOnlyCountedUntilTheOwnerSwitches() {
        StandardEnvironment env = environment(Map.of());
        assertThat(env.getProperty("parkio.parking.retention.ended-spots")).isEqualTo("P365D");
        assertThat(env.getProperty("parkio.parking.retention.ended-spots-enabled")).isEqualTo("true");
        assertThat(env.getProperty("parkio.parking.retention.ended-spots-dry-run")).isEqualTo("true");
        assertThat(env.getProperty("parkio.parking.retention.ended-spots-batch-size")).isEqualTo("500");

        StandardEnvironment switched = environment(Map.of(
                "PARKIO_PARKING_RETENTION_ENDED_SPOTS", "P400D",
                "PARKIO_PARKING_RETENTION_ENDED_SPOTS_ENABLED", "false",
                "PARKIO_PARKING_RETENTION_ENDED_SPOTS_DRY_RUN", "false",
                "PARKIO_PARKING_RETENTION_ENDED_SPOTS_BATCH_SIZE", "50",
                "PARKIO_MODERATION_SERVICE_URI", "http://moderation-service:8087"));
        assertThat(switched.getProperty("parkio.parking.retention.ended-spots")).isEqualTo("P400D");
        assertThat(switched.getProperty("parkio.parking.retention.ended-spots-enabled")).isEqualTo("false");
        assertThat(switched.getProperty("parkio.parking.retention.ended-spots-dry-run")).isEqualTo("false");
        assertThat(switched.getProperty("parkio.parking.retention.ended-spots-batch-size")).isEqualTo("50");
        assertThat(switched.getProperty("parkio.moderation.client.base-url"))
                .isEqualTo("http://moderation-service:8087");
    }

    @Test
    void theComposeVariablesReachTheSwitches() {
        StandardEnvironment env = environment(Map.of(
                "PARKIO_DECISION_AUDIT_RETENTION_DRY_RUN", "false",
                "PARKIO_CALIBRATION_RETENTION", "P90D",
                "PARKIO_OUTCOME_HISTORY_RETENTION", "P400D",
                "PARKIO_OUTCOME_HISTORY_RETENTION_DRY_RUN", "false",
                "PARKIO_OUTCOME_HISTORY_RETENTION_ENABLED", "false",
                "PARKIO_OUTCOME_HISTORY_RETENTION_BATCH_SIZE", "50",
                "PARKIO_MUNICIPAL_SYNC_RUN_RETENTION_BATCH_SIZE", "250",
                "PARKIO_OUTCOME_TRIGGER_RETENTION_ENABLED", "false",
                "PARKIO_RETENTION_MAX_BATCHES", "5"));

        assertThat(env.getProperty("parkio.lifecycle.decision-audit-retention.dry-run")).isEqualTo("false");
        assertThat(env.getProperty("parkio.lifecycle.calibration-retention.retention")).isEqualTo("P90D");
        assertThat(env.getProperty("parkio.lifecycle.outcome-history-retention.retention")).isEqualTo("P400D");
        assertThat(env.getProperty("parkio.lifecycle.outcome-history-retention.dry-run")).isEqualTo("false");
        assertThat(env.getProperty("parkio.lifecycle.outcome-history-retention.enabled")).isEqualTo("false");
        assertThat(env.getProperty("parkio.lifecycle.outcome-history-retention.batch-size")).isEqualTo("50");
        assertThat(env.getProperty("parkio.lifecycle.municipal-sync-run-retention.batch-size")).isEqualTo("250");
        assertThat(env.getProperty("parkio.lifecycle.outcome-trigger-retention.enabled")).isEqualTo("false");
        assertThat(env.getProperty("parkio.lifecycle.retention.max-batches-per-run")).isEqualTo("5");
    }

    private static StandardEnvironment environment(Map<String, Object> variables) {
        StandardEnvironment env = new StandardEnvironment();
        MutablePropertySources sources = env.getPropertySources();
        sources.remove(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
        sources.remove(StandardEnvironment.SYSTEM_PROPERTIES_PROPERTY_SOURCE_NAME);
        sources.addFirst(new SystemEnvironmentPropertySource("environment", variables));
        MainApplicationYaml.propertySources().forEach(sources::addLast);
        return env;
    }
}
