package com.parkio.moderation.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;

/**
 * The erasure backfill's settings (owner decision D-P7) agree in the production {@code application.yml} and the
 * Compose passthrough, whose own {@code :-default} wins in production: on, in dry run, 500 rows per batch and 50
 * batches per run. The files are read from disk on purpose: {@code src/test/resources} carries its own
 * {@code application.yml}.
 */
class ErasureBackfillDefaultsTest {

    private static final Path ROOT = Path.of("").toAbsolutePath();
    private static final Path APPLICATION_YAML = ROOT.resolve("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = ROOT.resolve("../../docker/docker-compose.apps.yml").normalize();

    @Test
    void applicationYamlShipsTheJobOnInDryRun() throws Exception {
        List<String> lines = Files.readAllLines(APPLICATION_YAML).stream().map(String::strip).toList();
        assertThat(lines).contains(
                "enabled: ${PARKIO_MODERATION_ERASURE_BACKFILL_ENABLED:true}",
                "dry-run: ${PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN:true}",
                "batch-size: ${PARKIO_MODERATION_ERASURE_BACKFILL_BATCH_SIZE:500}",
                "max-batches-per-run: ${PARKIO_MODERATION_ERASURE_BACKFILL_MAX_BATCHES:50}");
    }

    @Test
    void composePassesTheSameDefaults() throws Exception {
        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_MODERATION_ERASURE_BACKFILL"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_MODERATION_ERASURE_BACKFILL_ENABLED: ${PARKIO_MODERATION_ERASURE_BACKFILL_ENABLED:-true}",
                "PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN: ${PARKIO_MODERATION_ERASURE_BACKFILL_DRY_RUN:-true}",
                "PARKIO_MODERATION_ERASURE_BACKFILL_BATCH_SIZE: ${PARKIO_MODERATION_ERASURE_BACKFILL_BATCH_SIZE:-500}",
                "PARKIO_MODERATION_ERASURE_BACKFILL_MAX_BATCHES: ${PARKIO_MODERATION_ERASURE_BACKFILL_MAX_BATCHES:-50}");
    }

    @Test
    void anEmptyBatchOrCapStopsTheServiceFromStarting() {
        assertThatThrownBy(() -> new ErasureBackfillJob(new JdbcTemplate(), new SimpleMeterRegistry(), true, true, 0,
                50)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ErasureBackfillJob(new JdbcTemplate(), new SimpleMeterRegistry(), true, true, 500,
                0)).isInstanceOf(IllegalArgumentException.class);
    }
}
