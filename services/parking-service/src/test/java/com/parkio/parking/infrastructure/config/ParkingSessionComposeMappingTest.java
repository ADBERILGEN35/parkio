package com.parkio.parking.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Test;

/**
 * The parking session runbook tells an operator to stop reminders, auto-complete or the whole job with an
 * environment variable. The variable reaches the container only through a mapping in the Compose file, and a
 * mapping whose default differs from application.yml changes the setting on deploy.
 */
class ParkingSessionComposeMappingTest {

    private static final Path DOCKER_AND_DOCS = IzumReadTimeoutConfigTest.ROOT.resolve("../..").normalize();
    private static final Path RUNBOOK =
            DOCKER_AND_DOCS.resolve("docs/operations/parking-session-stale-runbook.md");
    private static final Path COMPOSE = DOCKER_AND_DOCS.resolve("docker/docker-compose.apps.yml");

    /** Not mapped on purpose: it only overrides PARKIO_PARKING_SESSION_SCHEDULER_BATCH_SIZE. */
    private static final String LEGACY_BATCH_SIZE = "PARKIO_PARKING_SESSION_STALE_BATCH_SIZE";

    private static final Pattern ROW = Pattern.compile(
            "^\\|\\s*`[a-z0-9.-]+`\\s*\\|\\s*`(PARKIO_PARKING_SESSION_[A-Z0-9_]+)`\\s*\\|\\s*`([^`]+)`.*\\|$");
    private static final Pattern MAPPING = Pattern.compile(
            "^(PARKIO_PARKING_SESSION_[A-Z0-9_]+): \\$\\{\\1:-([^}]*)}$");
    private static final Pattern PLACEHOLDER = Pattern.compile(
            "\\$\\{(PARKIO_PARKING_SESSION_[A-Z0-9_]+):([^}]*)}");

    @Test
    void everySettingOfTheRunbookReachesTheContainerWithTheDefaultOfApplicationYaml() throws IOException {
        Map<String, String> yaml = matches(MainApplicationYaml.FILE, PLACEHOLDER);
        Map<String, String> runbook = matches(RUNBOOK, ROW);

        assertThat(yaml).hasSize(13).containsKey(LEGACY_BATCH_SIZE);
        assertThat(runbook).isEqualTo(yaml);

        Map<String, String> mapped = new HashMap<>(yaml);
        mapped.remove(LEGACY_BATCH_SIZE);
        assertThat(matches(COMPOSE, MAPPING)).isEqualTo(mapped);
    }

    /** The job prefers the legacy batch size whenever it is positive, so its default has to be 0. */
    @Test
    void theLegacyBatchSizeOverridesTheSchedulerBatchSizeOnlyWhenItIsSet() {
        assertThat(legacyBatchSize(Map.of())).isZero();
        assertThat(legacyBatchSize(Map.of(LEGACY_BATCH_SIZE, "25"))).isEqualTo(25);
    }

    private static int legacyBatchSize(Map<String, Object> environment) {
        return MainApplicationYaml.bind(
                "parkio.lifecycle.parking-session-stale.batch-size", Integer.class, environment);
    }

    private static Map<String, String> matches(Path file, Pattern pattern) throws IOException {
        Map<String, String> found = new HashMap<>();
        for (String line : Files.readAllLines(file)) {
            Matcher matcher = pattern.matcher(line.strip());
            if (matcher.find()) {
                assertThat(found.put(matcher.group(1), matcher.group(2)))
                        .as("second entry of %s in %s", matcher.group(1), file.getFileName()).isNull();
            }
        }
        return found;
    }
}
