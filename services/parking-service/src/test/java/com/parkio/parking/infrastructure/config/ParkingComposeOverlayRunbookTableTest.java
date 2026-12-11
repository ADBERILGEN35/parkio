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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * The municipal runbook's Compose table is the list of parking-service settings an operator may set in the env
 * file. A value set there reaches the container only through a mapping in the production overlay, and a mapping
 * whose default differs from application.yml changes the setting on deploy. So every row is mapped, with the
 * default the row and application.yml give.
 */
class ParkingComposeOverlayRunbookTableTest {

    private static final Path RUNBOOK = IzumReadTimeoutConfigTest.ROOT
            .resolve("../../docs/operations/municipal-parking-source-runbook.md").normalize();

    /** {@code | `parkio.municipal.izum.enabled` | `PARKIO_MUNICIPAL_IZUM_ENABLED` | false |}. */
    private static final Pattern ROW = Pattern.compile(
            "^\\|\\s*`([a-z0-9.-]+)`\\s*\\|\\s*`((?:PARKIO_MUNICIPAL|PARKIO_GEOCODING)_[A-Z_]+)`\\s*\\|\\s*([^|]+?)\\s*\\|$");

    /** {@code PARKIO_X: ${PARKIO_X:-default}}, quoted when the default holds spaces. */
    private static final Pattern MAPPING = Pattern.compile(
            "^((?:PARKIO_MUNICIPAL|PARKIO_GEOCODING)_[A-Z_]+): \"?\\$\\{\\1:-([^}]*)}\"?$");

    @Test
    void everyVariableOfTheTableIsMappedWithTheDefaultTheTableAndApplicationYamlGive() throws IOException {
        Map<String, String> rows = runbookRows();
        Map<String, String> overlay = overlayMappings();
        String yaml = Files.readString(MainApplicationYaml.FILE);

        assertThat(rows).isNotEmpty();
        rows.forEach((variable, documented) -> {
            assertThat(overlay).as("overlay mapping of %s", variable).containsKey(variable);
            String mapped = overlay.get(variable);
            // A row may explain its default in parentheses: "true (on in the running deployment; ...)".
            assertThat(documented.equals(mapped) || documented.startsWith(mapped + " ("))
                    .as("runbook default %s of %s against overlay default %s", documented, variable, mapped)
                    .isTrue();
            Matcher placeholder = Pattern.compile("\\$\\{" + Pattern.quote(variable) + ":([^}]*)}").matcher(yaml);
            // Settings application.yml gives a plain value are compared by binding in
            // MunicipalFeedComposeOverlayMappingTest.
            if (placeholder.find()) {
                assertThat(placeholder.group(1)).as("application.yml default of %s", variable).isEqualTo(mapped);
                assertThat(placeholder.find()).as("second application.yml default of %s", variable).isFalse();
            }
        });
    }

    /** The settings the runbook names for tuning in its text are rows of the table, so the overlay maps them. */
    @ParameterizedTest
    @ValueSource(strings = {
            "PARKIO_MUNICIPAL_IZUM_OPERATING_MODE",
            "PARKIO_MUNICIPAL_ISPARK_OPERATING_MODE",
            "PARKIO_MUNICIPAL_ANPARK_OPERATING_MODE",
            "PARKIO_MUNICIPAL_KONYA_OPERATING_MODE",
            "PARKIO_MUNICIPAL_KAYSERI_OPERATING_MODE",
            "PARKIO_MUNICIPAL_OSM_OPERATING_MODE",
            "PARKIO_MUNICIPAL_DISCOVERY_DUPLICATE_RADIUS_METERS",
            "PARKIO_MUNICIPAL_DISCOVERY_OVERFETCH_FACTOR",
            "PARKIO_MUNICIPAL_DISCOVERY_OVERFETCH_ABSOLUTE_MAX",
            "PARKIO_MUNICIPAL_SYNC_STABLE_REJECTED_RUNS",
            "PARKIO_MUNICIPAL_SYNC_STABLE_REJECTED_MAX_SHARE",
            "PARKIO_GEOCODING_BASE_URL",
            "PARKIO_GEOCODING_USER_AGENT",
            "PARKIO_GEOCODING_RL_LIMIT_FOR_PERIOD",
            "PARKIO_GEOCODING_RL_REFRESH_PERIOD",
            "PARKIO_GEOCODING_RL_TIMEOUT",
            "PARKIO_GEOCODING_BULKHEAD_MAX_CONCURRENT"})
    void aSettingTheRunbookNamesForTuningIsARowOfTheTable(String variable) throws IOException {
        assertThat(runbookRows()).containsKey(variable);
        assertThat(overlayMappings()).containsKey(variable);
    }

    /**
     * The address search names the product's own domain as its contact, the same as every municipal feed
     * client, so the provider's operators can reach whoever runs Parkio.
     */
    @Test
    void theAddressSearchContactIsTheDomainTheFeedClientsName() throws IOException {
        String yaml = Files.readString(MainApplicationYaml.FILE);
        Matcher feedAgent = Pattern.compile("user-agent: ParkioParkingService/1\\.0 \\(\\+(https://[a-z.]+)\\)").matcher(yaml);
        Matcher searchAgent = Pattern.compile("\\$\\{PARKIO_GEOCODING_USER_AGENT:Parkio/1\\.0 \\(\\+(https://[a-z.]+)\\)}")
                .matcher(yaml);

        assertThat(feedAgent.find()).isTrue();
        assertThat(searchAgent.find()).isTrue();
        assertThat(searchAgent.group(1)).isEqualTo(feedAgent.group(1));
        assertThat(new GeocodingProperties.Provider().getUserAgent()).contains("(+" + feedAgent.group(1) + ")");
    }

    private static Map<String, String> runbookRows() throws IOException {
        Map<String, String> rows = new HashMap<>();
        for (String line : Files.readAllLines(RUNBOOK)) {
            Matcher row = ROW.matcher(line.strip());
            if (row.matches()) {
                String value = row.group(3).equals("(empty)") ? "" : row.group(3);
                assertThat(rows.put(row.group(2), value)).as("second row for %s", row.group(2)).isNull();
            }
        }
        return rows;
    }

    private static Map<String, String> overlayMappings() throws IOException {
        Map<String, String> mappings = new HashMap<>();
        for (String line : Files.readAllLines(IzumReadTimeoutConfigTest.AZURE_COMPOSE)) {
            Matcher mapping = MAPPING.matcher(line.strip());
            if (mapping.matches()) {
                assertThat(mappings.put(mapping.group(1), mapping.group(2)))
                        .as("second mapping of %s", mapping.group(1)).isNull();
            }
        }
        return mappings;
    }
}
