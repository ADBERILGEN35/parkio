package com.parkio.moderation.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

/**
 * The report limits (owner decision D-P6) agree in three places: the Java defaults, the production
 * {@code application.yml}, and the Compose passthrough, whose own {@code :-default} wins over the
 * application.yml default in production. The files are read from disk on purpose:
 * {@code src/test/resources} carries its own {@code application.yml}.
 */
class ReportSettingsDefaultsTest {

    private static final Path ROOT = Path.of("").toAbsolutePath();
    private static final Path APPLICATION_YAML = ROOT.resolve("src/main/resources/application.yml");
    private static final Path APPS_COMPOSE = ROOT.resolve("../../docker/docker-compose.apps.yml").normalize();

    @Test
    void javaDefaultsAreThirtyReportsInTwentyFourHoursAndADayForAnEndedSpot() {
        ReportSettings defaults = ReportSettings.defaults();
        assertThat(defaults.maxReports()).isEqualTo(30);
        assertThat(defaults.window()).isEqualTo(Duration.parse("PT24H"));
        assertThat(defaults.endedSpotWindow()).isEqualTo(Duration.parse("PT24H"));
    }

    @Test
    void applicationYamlCarriesTheSameDefaults() throws Exception {
        List<String> lines = Files.readAllLines(APPLICATION_YAML).stream().map(String::strip).toList();
        assertThat(lines).contains(
                "max-reports: ${PARKIO_MODERATION_REPORT_LIMIT_MAX_REPORTS:30}",
                "window: ${PARKIO_MODERATION_REPORT_LIMIT_WINDOW:PT24H}",
                "ended-spot-report-window: ${PARKIO_MODERATION_ENDED_SPOT_REPORT_WINDOW:PT24H}");
    }

    @Test
    void composePassesTheSameDefaults() throws Exception {
        List<String> mappings = Files.readAllLines(APPS_COMPOSE).stream()
                .map(String::strip)
                .filter(line -> line.startsWith("PARKIO_MODERATION_REPORT_LIMIT_")
                        || line.startsWith("PARKIO_MODERATION_ENDED_SPOT_REPORT_WINDOW"))
                .toList();
        assertThat(mappings).containsExactly(
                "PARKIO_MODERATION_REPORT_LIMIT_MAX_REPORTS: ${PARKIO_MODERATION_REPORT_LIMIT_MAX_REPORTS:-30}",
                "PARKIO_MODERATION_REPORT_LIMIT_WINDOW: ${PARKIO_MODERATION_REPORT_LIMIT_WINDOW:-PT24H}",
                "PARKIO_MODERATION_ENDED_SPOT_REPORT_WINDOW: ${PARKIO_MODERATION_ENDED_SPOT_REPORT_WINDOW:-PT24H}");
    }

    @Test
    void aLimitBelowOneOrAnEmptyWindowStopsTheServiceFromStarting() {
        assertThatThrownBy(() -> new ReportSettings(0, Duration.ofHours(24), Duration.ofHours(24)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ReportSettings(30, Duration.ZERO, Duration.ofHours(24)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(() -> new ReportSettings(30, Duration.ofHours(24), Duration.ofHours(-1)))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(new ReportSettings(30, Duration.ofHours(24), Duration.ZERO).endedSpotWindow()).isZero();
    }
}
