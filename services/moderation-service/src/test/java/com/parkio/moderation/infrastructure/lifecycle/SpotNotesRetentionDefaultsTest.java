package com.parkio.moderation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.AppealSettings;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The spot-notes retention job's settings (owner decision D-P1) agree in the production {@code application.yml}
 * and the Compose passthrough, whose own {@code :-default} wins in production: on, in dry run, 90 days, and a
 * spot without a recorded end gone one day after its owner was noted. The files are read from disk on purpose:
 * {@code src/test/resources} carries its own {@code application.yml}.
 */
class SpotNotesRetentionDefaultsTest {

    private static final Path ROOT = Path.of("").toAbsolutePath();
    private static final Path APPLICATION_YAML = ROOT.resolve("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = ROOT.resolve("../../docker/docker-compose.apps.yml").normalize();
    private static final Duration MARGIN = Duration.ofDays(1);

    @Test
    void applicationYamlShipsTheJobOnInDryRunWithNinetyDays() throws Exception {
        List<String> lines = Files.readAllLines(APPLICATION_YAML).stream().map(String::strip).toList();
        assertThat(lines).contains(
                "enabled: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_ENABLED:true}",
                "dry-run: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN:true}",
                "retention: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION:P90D}",
                "unended-spot-margin: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_UNENDED_SPOT_MARGIN:P1D}",
                "batch-size: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_BATCH_SIZE:1000}",
                "max-batches-per-run: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_MAX_BATCHES:50}");
    }

    @Test
    void composePassesTheSameDefaults() throws Exception {
        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_MODERATION_SPOT_NOTES_RETENTION"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_MODERATION_SPOT_NOTES_RETENTION_ENABLED: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_ENABLED:-true}",
                "PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_DRY_RUN:-true}",
                "PARKIO_MODERATION_SPOT_NOTES_RETENTION: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION:-P90D}",
                "PARKIO_MODERATION_SPOT_NOTES_RETENTION_UNENDED_SPOT_MARGIN: "
                        + "${PARKIO_MODERATION_SPOT_NOTES_RETENTION_UNENDED_SPOT_MARGIN:-P1D}",
                "PARKIO_MODERATION_SPOT_NOTES_RETENTION_BATCH_SIZE: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_BATCH_SIZE:-1000}",
                "PARKIO_MODERATION_SPOT_NOTES_RETENTION_MAX_BATCHES: ${PARKIO_MODERATION_SPOT_NOTES_RETENTION_MAX_BATCHES:-50}");
    }

    @Test
    void anEmptyPeriodOrBatchStopsTheServiceFromStarting() {
        JdbcTemplate jdbc = new JdbcTemplate();
        Clock clock = Clock.systemUTC();
        assertThatThrownBy(() -> new SpotNotesRetentionJob(jdbc, clock, new SimpleMeterRegistry(),
                AppealSettings.defaults(), true, true, Duration.ZERO, MARGIN, 1000, 50))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new SpotNotesRetentionJob(jdbc, clock, new SimpleMeterRegistry(),
                AppealSettings.defaults(), true, true, Duration.ofDays(90), MARGIN, 0, 50))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new SpotNotesRetentionJob(jdbc, clock, new SimpleMeterRegistry(),
                AppealSettings.defaults(), true, true, Duration.ofDays(90), MARGIN, 1000, 0))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void aNegativeMarginStopsTheServiceFromStarting() {
        assertThatThrownBy(() -> new SpotNotesRetentionJob(new JdbcTemplate(), Clock.systemUTC(),
                new SimpleMeterRegistry(), AppealSettings.defaults(), true, true, Duration.ofDays(90),
                Duration.ofHours(-1), 1000, 50))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
