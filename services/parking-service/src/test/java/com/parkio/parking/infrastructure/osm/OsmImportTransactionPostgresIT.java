package com.parkio.parking.infrastructure.osm;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.parkio.parking.application.OsmImportApplicationService;
import com.parkio.parking.application.OsmImportResult;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalSourceLinkRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.osm.OsmGeoJsonParkingParser;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * The OSM import's transaction shape against PostgreSQL with a one-second idle-in-transaction guard on every
 * pooled connection (production uses the same guard with a longer limit). An import-long transaction is ended
 * by the guard while the file is parsed, and a feature listed twice with a stored match waits on rows that
 * transaction changed. Conflation is on and auto-match off, as in hosted beta.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class OsmImportTransactionPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_osm_import_tx_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired OsmImportApplicationService importService;
    @Autowired MunicipalDataSourceRepository sources;
    @Autowired MunicipalFacilityRepository facilities;
    @Autowired MunicipalSourceLinkRepository links;
    @Autowired JdbcTemplate jdbc;
    @MockitoSpyBean OsmGeoJsonParkingParser parser;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.datasource.hikari.connection-init-sql",
                () -> "SET idle_in_transaction_session_timeout = '1s'");
        registry.add("spring.flyway.postgresql.transactional-lock", () -> "false");
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("parkio.municipal.enabled", () -> "true");
        registry.add("parkio.municipal.osm.import-enabled", () -> "true");
        registry.add("parkio.municipal.osm.conflation-enabled", () -> "true");
        registry.add("parkio.municipal.osm.auto-match-enabled", () -> "false");
        registry.add("parkio.municipal.osm.publication-enabled", () -> "true");
        registry.add("parkio.municipal.osm.label-policy", () -> "osm-label-v1");
        registry.add("parkio.municipal.registry.provenance-ingest-write-enabled", () -> "true");
    }

    @Test
    @Timeout(value = 60, unit = TimeUnit.SECONDS)
    void anImportThatOutlastsTheIdleGuardCompletes() throws Exception {
        doAnswer(invocation -> {
            Thread.sleep(2_500);
            return invocation.callRealMethod();
        }).when(parser).parse(any());

        OsmImportResult result = importService.importPath(
                geojson(feature("node/5101", 38.4600, 27.2000, "Bornova Test Otopark")), false);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.inserted()).isEqualTo(1);
        assertThat(osmLinkFacility("node/5101")).isNotNull();
    }

    @Test
    @Timeout(value = 60, unit = TimeUnit.SECONDS)
    void aStoredAutomaticMatchDoesNotMoveTheLinkWhileAutoMatchIsOff() throws Exception {
        UUID izum = izumFacility("izum-osm-tx-auto", "Konak Test Otopark", 38.41871, 27.12831);
        Path file = geojson(feature("node/5201", 38.4187, 27.1283, "Konak Test Otopark"));

        assertThat(importService.importPath(file, false).status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(decision("node/5201")).isEqualTo("AUTO_MATCHED");
        UUID osmFacility = osmLinkFacility("node/5201");
        assertThat(osmFacility).isNotEqualTo(izum);

        assertThat(importService.importPath(file, false).status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);

        assertThat(osmLinkFacility("node/5201")).isEqualTo(osmFacility);
        assertThat(active(osmFacility)).isTrue();
    }

    @Test
    @Timeout(value = 60, unit = TimeUnit.SECONDS)
    void aFeatureListedTwiceWithAReviewedMatchIsImportedOnce() throws Exception {
        UUID izum = izumFacility("izum-osm-tx-twice", "Alsancak Test Otopark", 38.43801, 27.14301);
        String feature = feature("node/5301", 38.4380, 27.1430, "Alsancak Test Otopark");
        assertThat(importService.importPath(geojson(feature), false).status())
                .isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(jdbc.update("UPDATE municipal_facility_conflation_decisions "
                + "SET decision='MANUALLY_MATCHED', automatic=false, actor='reviewer' "
                + "WHERE external_id_a='node/5301' AND superseded=false")).isEqualTo(1);

        OsmImportResult twice = importService.importPath(geojson(feature, feature), false);

        assertThat(twice.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(twice.elementsRead()).isEqualTo(2);
        assertThat(twice.extracted()).isEqualTo(1);
        assertThat(twice.rejected()).isEqualTo(1);
        assertThat(osmLinkFacility("node/5301")).isEqualTo(izum);
        assertThat(jdbc.queryForObject("SELECT quality_report_json FROM municipal_osm_import_runs "
                + "ORDER BY created_at DESC LIMIT 1", String.class))
                .containsPattern("\"duplicate_feature\":\\s*1\\b");
    }

    @Test
    @Timeout(value = 60, unit = TimeUnit.SECONDS)
    void aFeatureWithABrokenGeometryKeepsItsCarParkAndOneThatLeftTheAreaDoesNot() throws Exception {
        String stays = feature("node/5401", 38.4600, 27.2000, "Bornova Birinci Otopark");
        String second = feature("node/5402", 38.4650, 27.2050, "Bornova Ikinci Otopark");
        importService.importPath(geojson(stays, second), false);
        UUID facility = osmLinkFacility("node/5402");

        OsmImportResult broken = importService.importPath(
                geojson(stays, second.replace("[27.205,38.465]", "[]")), false);

        assertThat(broken.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(broken.rejected()).isEqualTo(1);
        assertThat(broken.extracted()).isEqualTo(1);
        assertThat(active(facility)).isTrue();

        // Without a readable identity nobody can say which car park the feature is, so none is removed.
        OsmImportResult unnamed = importService.importPath(
                geojson(stays, second.replace("node", "nothing")), false);
        assertThat(unnamed.rejected()).isEqualTo(1);
        assertThat(unnamed.deactivated()).isZero();
        assertThat(active(facility)).isTrue();

        importService.importPath(geojson(stays, feature("node/5402", 41.0, 29.0, "Bornova Ikinci Otopark")), false);
        assertThat(active(facility)).isFalse();
    }

    @Test
    @Timeout(value = 60, unit = TimeUnit.SECONDS)
    void aFileWithoutOneReadableCarParkRemovesNothing() throws Exception {
        String first = feature("node/5501", 38.4700, 27.2100, "Bornova Ucuncu Otopark");
        String second = feature("node/5502", 38.4750, 27.2150, "Bornova Dorduncu Otopark");
        importService.importPath(geojson(first, second), false);

        OsmImportResult result = importService.importPath(
                geojson(first.replace("[27.21,38.47]", "[]")), false);

        assertThat(result.extracted()).isZero();
        assertThat(result.rejected()).isEqualTo(1);
        assertThat(result.deactivated()).isZero();
        assertThat(jdbc.queryForObject("SELECT quality_report_json FROM municipal_osm_import_runs "
                + "ORDER BY created_at DESC LIMIT 1", String.class))
                .containsPattern("\"removalSkipped\":\\s*\"no_readable_features\"");
        assertThat(active(osmLinkFacility("node/5501"))).isTrue();
        assertThat(active(osmLinkFacility("node/5502"))).isTrue();
    }

    private UUID izumFacility(String externalId, String name, double lat, double lng) {
        UUID sourceId = sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY).id();
        NormalizedMunicipalFacility facility = new NormalizedMunicipalFacility(
                externalId, "Izmir Belediyesi", MunicipalFacilityType.OFF_STREET, name, null,
                lat, lng, 120, MunicipalAccessClassification.PUBLIC, Map.of(), "hash-" + externalId);
        Instant now = Instant.now();
        UUID id = facilities.upsert(sourceId, facility, now).id();
        links.upsert(id, sourceId, facility, now);
        return id;
    }

    private UUID osmLinkFacility(String externalId) {
        return jdbc.queryForObject("SELECT l.facility_id FROM municipal_facility_source_links l "
                + "JOIN municipal_data_sources s ON s.id=l.source_id "
                + "WHERE s.source_key=? AND l.external_id=?",
                UUID.class, OsmGeofabrikSourceKeys.SOURCE_KEY, externalId);
    }

    private String decision(String osmExternalId) {
        return jdbc.queryForObject("SELECT decision FROM municipal_facility_conflation_decisions "
                + "WHERE external_id_a=? AND superseded=false", String.class, osmExternalId);
    }

    private Boolean active(UUID facilityId) {
        return jdbc.queryForObject(
                "SELECT active FROM municipal_parking_facilities WHERE id=?", Boolean.class, facilityId);
    }

    private static String feature(String id, double lat, double lng, String name) {
        long osmId = Long.parseLong(id.substring(id.indexOf('/') + 1));
        return """
                {"type":"Feature","id":"%s","geometry":{"type":"Point","coordinates":[%s,%s]},
                 "properties":{"osmType":"node","osmId":%d,"amenity":"parking","name":"%s",
                   "operator":"Izmir Belediyesi","access":"yes","fee":"yes","capacity":"120",
                   "parking":"surface"}}
                """.formatted(id, lng, lat, osmId, name);
    }

    private static Path geojson(String... features) throws IOException {
        Path file = Files.createTempDirectory("parkio-osm-tx-it").resolve("import.geojson");
        Files.writeString(file, """
                {"type":"FeatureCollection","parkioImportVersion":"osm-parking-geojson-v1","features":[%s]}
                """.formatted(String.join(",", features)));
        return file;
    }
}
