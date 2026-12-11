package com.parkio.notification.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * A notice naming a moderation case is kept while its appeal may be open, so this service's appeal window must move
 * with moderation-service's. In production one variable sets both: the Compose file maps
 * {@code PARKIO_MODERATION_APPEAL_WINDOW} into notification-service under a name of its own, which leaves
 * moderation-service's mappings its own (its {@code AppealSettingsDefaultsTest}). The files are read from disk on
 * purpose: {@code src/test/resources} carries its own {@code application.yml}.
 */
class AppealWindowSettingsTest {

    private static final Path ROOT = Path.of("").toAbsolutePath();
    private static final Path APPLICATION_YAML = ROOT.resolve("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = ROOT.resolve("../../docker/docker-compose.apps.yml").normalize();

    @Test
    void applicationYamlReadsItsOwnNameWithModerationsDefault() throws Exception {
        List<String> lines = Files.readAllLines(APPLICATION_YAML).stream().map(String::strip).toList();
        assertThat(lines).contains("appeal-window: ${PARKIO_NOTIFICATION_APPEAL_WINDOW:P30D}");
    }

    @Test
    void composeSetsItFromModerationsVariable() throws Exception {
        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_NOTIFICATION_APPEAL_"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_NOTIFICATION_APPEAL_WINDOW: ${PARKIO_MODERATION_APPEAL_WINDOW:-P30D}");
    }
}
