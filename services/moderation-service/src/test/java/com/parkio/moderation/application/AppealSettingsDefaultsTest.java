package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The appeal defaults must agree in three places: the Java defaults, the production
 * {@code application.yml}, and the Compose passthrough, whose own {@code :-default} wins over the
 * application.yml default in production. The files are read from disk on purpose:
 * {@code src/test/resources} carries its own {@code application.yml}.
 */
class AppealSettingsDefaultsTest {

    private static final Path ROOT = Path.of("").toAbsolutePath();
    private static final Path APPLICATION_YAML = ROOT.resolve("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = ROOT.resolve("../../docker/docker-compose.apps.yml").normalize();

    @Test
    void javaDefaultsAreThirtyDaysWithReversalsOn() {
        AppealSettings defaults = AppealSettings.defaults();
        assertThat(defaults.window()).isEqualTo(Duration.ofDays(30)).isEqualTo(Duration.parse("P30D"));
        assertThat(defaults.reversalEnabled()).isTrue();
    }

    @Test
    void applicationYamlCarriesTheSameDefaults() throws Exception {
        List<String> lines = Files.readAllLines(APPLICATION_YAML).stream().map(String::strip).toList();
        assertThat(lines).contains(
                "window: ${PARKIO_MODERATION_APPEAL_WINDOW:P30D}",
                "reversal-enabled: ${PARKIO_MODERATION_APPEAL_REVERSAL_ENABLED:true}");
    }

    @Test
    void composePassesTheSameDefaults() throws Exception {
        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_MODERATION_APPEAL_"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_MODERATION_APPEAL_WINDOW: ${PARKIO_MODERATION_APPEAL_WINDOW:-P30D}",
                "PARKIO_MODERATION_APPEAL_REVERSAL_ENABLED: ${PARKIO_MODERATION_APPEAL_REVERSAL_ENABLED:-true}");
    }
}
