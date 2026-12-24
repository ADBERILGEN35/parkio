package com.parkio.parking.infrastructure.persistence.municipal;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.Mockito.doAnswer;

import com.parkio.parking.application.IzelmanImportApplicationService;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.externalsource.izelman.SourceAgeClassification;
import com.parkio.parking.externalsource.izelman.TariffCurrentness;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.persistence.IzelmanImportRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.RoadsideDiscoveryQueryAdapter;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import com.parkio.parking.testsupport.PostgisTestImages;
import org.testcontainers.utility.DockerImageName;

@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@Import(IzelmanImportPostgresIT.FixedClockConfiguration.class)
class IzelmanImportPostgresIT {
    private static final Instant TEST_NOW = Instant.parse("2026-07-30T00:00:00Z");
    private static final DockerImageName POSTGIS =
            PostgisTestImages.dockerImageName();

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(POSTGIS)
            .withDatabaseName("parkio_izelman_it")
            .withUsername("parkio")
            .withPassword("parkio");

    static final Path INPUT_DIR = createInputDir();

    @Autowired IzelmanImportApplicationService importService;
    @Autowired JdbcTemplate jdbc;
    @Autowired Clock clock;
    @Autowired IzelmanProperties izelman;
    @Autowired RoadsideDiscoveryQueryAdapter roadsideDiscovery;
    @MockitoSpyBean IzelmanImportRepositoryAdapter repository;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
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
        registry.add("parkio.municipal.izelman.enabled", () -> "true");
        registry.add("parkio.municipal.izelman.facility-import-enabled", () -> "true");
        registry.add("parkio.municipal.izelman.roadside-import-enabled", () -> "true");
        registry.add("parkio.municipal.izelman.tariff-import-enabled", () -> "true");
        registry.add("parkio.municipal.izelman.facility-publication-enabled", () -> "false");
        registry.add("parkio.municipal.izelman.roadside-publication-enabled", () -> "false");
        registry.add("parkio.municipal.izelman.tariff-publication-enabled", () -> "false");
        registry.add("parkio.municipal.izelman.allowed-input-dir", () -> INPUT_DIR.toString());
    }

    @BeforeEach
    void cleanIzelmanRows() {
        izelman.setRoadsidePublicationEnabled(false);
        jdbc.update("DELETE FROM municipal_tariff_rate_bands");
        jdbc.update("DELETE FROM municipal_tariff_assignments");
        jdbc.update("DELETE FROM municipal_tariff_plans");
        jdbc.update("DELETE FROM municipal_roadside_source_links");
        jdbc.update("DELETE FROM municipal_roadside_segments");
        jdbc.update("DELETE FROM municipal_izelman_import_runs");
        jdbc.update("DELETE FROM municipal_facility_source_links WHERE source_id IN "
                + "(SELECT id FROM municipal_data_sources WHERE family_key='izelman')");
        jdbc.update("DELETE FROM municipal_source_sync_runs WHERE source_id IN "
                + "(SELECT id FROM municipal_data_sources WHERE family_key='izelman')");
        jdbc.update("DELETE FROM municipal_parking_facilities WHERE primary_source_key LIKE 'izelman-%'");
    }

    @Test
    void facilityImportIsIdempotentAndWritesNoOccupancy() throws Exception {
        var first = importService.importConfigured(IzelmanSourceKeys.OPEN, false);
        assertThat(first.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(first.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(first.accepted()).isEqualTo(1);
        assertThat(first.rejected()).isEqualTo(1);
        assertThat(first.ageClassification()).isEqualTo(SourceAgeClassification.HISTORICAL);

        var second = importService.importConfigured(IzelmanSourceKeys.OPEN, false);
        assertThat(second.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(second.unchanged()).isEqualTo(1);

        Integer facilities = jdbc.queryForObject(
                "SELECT count(*) FROM municipal_parking_facilities WHERE primary_source_key=?",
                Integer.class, IzelmanSourceKeys.OPEN);
        Integer snapshots = jdbc.queryForObject("SELECT count(*) FROM municipal_occupancy_snapshots", Integer.class);
        assertThat(facilities).isEqualTo(1);
        assertThat(snapshots).isZero();
    }

    @Test
    void aCorrectedCoordinateKeepsTheFacilityAndItsId() throws Exception {
        var first = importService.importConfigured(IzelmanSourceKeys.OPEN, false);
        assertThat(first.inserted()).isEqualTo(1);
        UUID facilityId = jdbc.queryForObject(
                "SELECT id FROM municipal_parking_facilities WHERE primary_source_key=?",
                UUID.class, IzelmanSourceKeys.OPEN);
        // The same car park, its latitude corrected by about 4 m: its hashed id changes.
        Path corrected = INPUT_DIR.resolve("corrected-open-facilities.csv");
        Files.writeString(corrected, "OTOPARK_ADI;ILCE;MAHALLE;ADRES;YER_TARIFI;ACILIS_SAATI;KAPANIS_SAATI;"
                + "KAPASITE;ENLEM;BOYLAM\r\n"
                + "Uckuyular Acik Otoparki;Balcova;Inciralti;Deniz Sokak;near pier;00:00;23:00;120;38.401274;27.051234\r\n",
                StandardCharsets.UTF_8);

        var second = importService.importPath(IzelmanSourceKeys.OPEN, corrected, false);

        assertThat(second.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(second.inserted()).isZero();
        assertThat(second.deactivated()).isZero();
        assertThat(jdbc.queryForList(
                "SELECT id FROM municipal_parking_facilities WHERE primary_source_key=?",
                UUID.class, IzelmanSourceKeys.OPEN)).containsExactly(facilityId);
        assertThat(jdbc.queryForObject(
                "SELECT active AND abs(latitude - 38.401274) < 1e-9 FROM municipal_parking_facilities WHERE id=?",
                Boolean.class, facilityId)).isTrue();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_facility_source_links l "
                        + "JOIN municipal_data_sources s ON s.id = l.source_id WHERE s.source_key=? AND l.active",
                Integer.class, IzelmanSourceKeys.OPEN)).isEqualTo(1);
    }

    @Test
    void theRightRoadsideFileBringsBackWhatAShortenedOneRemoved() throws Exception {
        izelman.setRoadsidePublicationEnabled(true);
        Path right = roadsideFile("right.csv", "Birinci Sokak", "Ikinci Sokak", "Ucuncu Sokak");
        Path shortened = roadsideFile("shortened.csv", "Birinci Sokak", "Ikinci Sokak");
        importService.importPath(IzelmanSourceKeys.ROADSIDE, right, false);
        assertThat(importService.importPath(IzelmanSourceKeys.ROADSIDE, shortened, false).deactivated()).isEqualTo(1);
        assertThat(listedRoadside()).containsExactlyInAnyOrder("Birinci Sokak", "Ikinci Sokak");

        var repaired = importService.importPath(IzelmanSourceKeys.ROADSIDE, right, false);

        assertThat(listedRoadside()).containsExactlyInAnyOrder("Birinci Sokak", "Ikinci Sokak", "Ucuncu Sokak");
        assertThat(repaired.updated()).isEqualTo(1);
        assertThat(repaired.unchanged()).isEqualTo(2);
    }

    @Test
    void theSameRoadsideFileFollowsThePublicationSwitch() throws Exception {
        Path file = roadsideFile("switch.csv", "Birinci Sokak");
        importService.importPath(IzelmanSourceKeys.ROADSIDE, file, false);
        assertThat(listedRoadside()).isEmpty();

        izelman.setRoadsidePublicationEnabled(true);
        assertThat(importService.importPath(IzelmanSourceKeys.ROADSIDE, file, false).updated()).isEqualTo(1);
        assertThat(listedRoadside()).containsExactly("Birinci Sokak");
        assertThat(importService.importPath(IzelmanSourceKeys.ROADSIDE, file, false).unchanged()).isEqualTo(1);

        izelman.setRoadsidePublicationEnabled(false);
        assertThat(importService.importPath(IzelmanSourceKeys.ROADSIDE, file, false).updated()).isEqualTo(1);
        assertThat(listedRoadside()).isEmpty();
    }

    @Test
    void anUnchangedRowStillFollowsItsContentDate() throws Exception {
        importService.importConfigured(IzelmanSourceKeys.ROADSIDE, false);
        importService.importConfigured(IzelmanSourceKeys.TARIFFS, false);
        assertThat(jdbc.update("UPDATE municipal_roadside_segments SET source_content_at='2020-01-01T00:00:00Z', "
                + "source_age_classification='AGING'")).isEqualTo(2);
        int plans = jdbc.update("UPDATE municipal_tariff_plans SET source_content_at='2020-01-01T00:00:00Z', "
                + "source_age_classification='CURRENT', currentness='CURRENT'");
        assertThat(plans).isPositive();

        assertThat(importService.importConfigured(IzelmanSourceKeys.ROADSIDE, false).updated()).isEqualTo(2);
        assertThat(importService.importConfigured(IzelmanSourceKeys.TARIFFS, false).updated()).isEqualTo(plans);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_roadside_segments "
                + "WHERE source_content_at='2022-11-25T00:00:00Z' AND source_age_classification='HISTORICAL'",
                Integer.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_tariff_plans "
                + "WHERE source_content_at='2024-09-02T00:00:00Z' AND source_age_classification<>'CURRENT' "
                + "AND currentness<>'CURRENT'", Integer.class)).isEqualTo(plans);
        assertThat(importService.importConfigured(IzelmanSourceKeys.ROADSIDE, false).unchanged()).isEqualTo(2);
        assertThat(importService.importConfigured(IzelmanSourceKeys.TARIFFS, false).unchanged()).isEqualTo(plans);
    }

    @Test
    void aRoadsideRowWithAnUnreadableCoordinateRemovesNoStreet() throws Exception {
        izelman.setRoadsidePublicationEnabled(true);
        String header = "OTOPARK_ADI;ILCE;ADRES_VEYA_TARIF;KAPASITE;ENLEM;BOYLAM\r\n";
        Path readable = INPUT_DIR.resolve("street.csv");
        Files.writeString(readable, header + "Birinci Sokak;Konak;Birinci Sokak;10;38.4201;27.1401\r\n");
        Path garbled = INPUT_DIR.resolve("street-garbled.csv");
        Files.writeString(garbled, header + "Birinci Sokak;Konak;Birinci Sokak;10;bogus;27.1401\r\n");
        importService.importPath(IzelmanSourceKeys.ROADSIDE, readable, false);

        assertThat(importService.importPath(IzelmanSourceKeys.ROADSIDE, garbled, false).deactivated()).isZero();

        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_roadside_segments "
                + "WHERE active AND geometry_kind='POINT'", Integer.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT quality_report_json FROM municipal_izelman_import_runs "
                        + "WHERE input_filename='street-garbled.csv'", String.class))
                .containsPattern("\"removalSkipped\":\\s*\"unreadable_rows\"");

        // The corrected file takes the entry without a place away again.
        assertThat(importService.importPath(IzelmanSourceKeys.ROADSIDE, readable, false).deactivated()).isEqualTo(1);
        assertThat(listedRoadside()).containsExactly("Birinci Sokak");
    }

    @Test
    void anUnreadableRowRemovesNoCarPark() throws Exception {
        String header = "OTOPARK_ADI;ILCE;ADRES;KAPASITE;ENLEM;BOYLAM\r\n";
        String first = "Birinci Otopark;Konak;Birinci Sokak;40;38.4201;27.1401\r\n";
        Path both = INPUT_DIR.resolve("two-facilities.csv");
        Files.writeString(both, header + first + "Ikinci Otopark;Konak;Ikinci Sokak;50;38.4301;27.1501\r\n");
        Path unreadable = INPUT_DIR.resolve("one-unreadable.csv");
        Files.writeString(unreadable, header + first + "Ikinci Otopark;Konak;Ikinci Sokak;50;;27.1501\r\n");
        Path one = INPUT_DIR.resolve("one-facility.csv");
        Files.writeString(one, header + first);
        importService.importPath(IzelmanSourceKeys.CLOSED, both, false);

        var result = importService.importPath(IzelmanSourceKeys.CLOSED, unreadable, false);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.rejected()).isEqualTo(1);
        assertThat(result.deactivated()).isZero();
        assertThat(activeFacilities(IzelmanSourceKeys.CLOSED)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT quality_report_json FROM municipal_izelman_import_runs "
                        + "WHERE input_filename='one-unreadable.csv'", String.class))
                .containsPattern("\"removalSkipped\":\\s*\"unreadable_rows\"");

        // A file that is readable to the end still removes what it no longer lists.
        assertThat(importService.importPath(IzelmanSourceKeys.CLOSED, one, false).deactivated()).isEqualTo(1);
        assertThat(activeFacilities(IzelmanSourceKeys.CLOSED)).isEqualTo(1);
    }

    @Test
    void roadsideAndTariffImportPreserveUnknownSemantics() {
        var roadside = importService.importConfigured(IzelmanSourceKeys.ROADSIDE, false);
        assertThat(roadside.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(roadside.accepted()).isGreaterThanOrEqualTo(1);

        Integer segments = jdbc.queryForObject("SELECT count(*) FROM municipal_roadside_segments", Integer.class);
        assertThat(segments).isEqualTo(2);

        var tariffs = importService.importConfigured(IzelmanSourceKeys.TARIFFS, false);
        assertThat(tariffs.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        Integer current = jdbc.queryForObject(
                "SELECT count(*) FROM municipal_tariff_plans WHERE currentness=?",
                Integer.class, TariffCurrentness.CURRENT.name());
        assertThat(current).isZero();
        Integer bands = jdbc.queryForObject("SELECT count(*) FROM municipal_tariff_rate_bands", Integer.class);
        assertThat(bands).isGreaterThan(0);
    }

    @Test
    void officialTariffMatrixDryRunProjectsPlansAndBandsWithoutCanonicalWrites() throws Exception {
        assertThat(clock.instant()).isEqualTo(TEST_NOW);

        Path fixtures = Path.of("src/test/resources/fixtures/municipal/izelman").toAbsolutePath();
        if (!Files.isDirectory(fixtures)) {
            fixtures = Path.of("services/parking-service/src/test/resources/fixtures/municipal/izelman")
                    .toAbsolutePath();
        }
        Files.copy(
                fixtures.resolve("official-otopark-ucretleri.csv"),
                INPUT_DIR.resolve(IzelmanSourceKeys.TARIFFS + ".csv"),
                java.nio.file.StandardCopyOption.REPLACE_EXISTING);

        Integer plansBefore = jdbc.queryForObject("SELECT count(*) FROM municipal_tariff_plans", Integer.class);
        Integer bandsBefore = jdbc.queryForObject("SELECT count(*) FROM municipal_tariff_rate_bands", Integer.class);
        Integer facilitiesBefore = jdbc.queryForObject(
                "SELECT count(*) FROM municipal_parking_facilities WHERE primary_source_key LIKE 'izelman%'",
                Integer.class);

        var dry = importService.importConfigured(IzelmanSourceKeys.TARIFFS, true);
        assertThat(dry.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(dry.dryRun()).isTrue();
        assertThat(dry.recordsRead()).isEqualTo(39);
        assertThat(dry.accepted()).isEqualTo(39);
        assertThat(dry.rejected()).isZero();
        assertThat(dry.plansAccepted()).isEqualTo(39);
        assertThat(dry.bandsAccepted()).isEqualTo(212);
        assertThat(dry.trueDuplicates()).isZero();
        assertThat(dry.ageClassification()).isEqualTo(SourceAgeClassification.AGING);
        assertThat(dry.inserted() + dry.updated()).isZero();

        Integer plansAfter = jdbc.queryForObject("SELECT count(*) FROM municipal_tariff_plans", Integer.class);
        Integer bandsAfter = jdbc.queryForObject("SELECT count(*) FROM municipal_tariff_rate_bands", Integer.class);
        Integer facilitiesAfter = jdbc.queryForObject(
                "SELECT count(*) FROM municipal_parking_facilities WHERE primary_source_key LIKE 'izelman%'",
                Integer.class);
        Integer current = jdbc.queryForObject(
                "SELECT count(*) FROM municipal_tariff_plans WHERE currentness=?",
                Integer.class, TariffCurrentness.CURRENT.name());
        assertThat(plansAfter).isEqualTo(plansBefore);
        assertThat(bandsAfter).isEqualTo(bandsBefore);
        assertThat(facilitiesAfter).isEqualTo(facilitiesBefore);
        assertThat(current).isZero();
    }

    @Test
    void aRowTheDatabaseRefusesIsRejectedAloneAndTheRunIsRecorded() throws Exception {
        AtomicBoolean refuseNext = new AtomicBoolean(true);
        doAnswer(invocation -> {
            if (refuseNext.getAndSet(false)) {
                // A real database error inside the row's write, as a refused value would raise.
                jdbc.queryForObject("SELECT 1 / 0", Integer.class);
            }
            return invocation.callRealMethod();
        }).when(repository).upsertRoadside(any(), any(), any(), any(), any(), anyBoolean());

        var roadside = importService.importConfigured(IzelmanSourceKeys.ROADSIDE, false);

        assertThat(roadside.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(roadside.accepted()).isEqualTo(1);
        // The second row repeats the first and is rejected as a duplicate in every run.
        assertThat(roadside.rejected()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_roadside_segments", Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM municipal_source_sync_runs r
                JOIN municipal_data_sources s ON s.id = r.source_id
                WHERE s.source_key = ? AND r.status = 'SUCCESS'
                """, Integer.class, IzelmanSourceKeys.ROADSIDE)).isEqualTo(1);
    }

    @Test
    void concurrentImportIsSkipped() throws Exception {
        UUID sourceId = jdbc.queryForObject(
                "SELECT id FROM municipal_data_sources WHERE source_key=?",
                UUID.class, IzelmanSourceKeys.OPEN);
        jdbc.update("INSERT INTO municipal_source_sync_runs(id,source_id,correlation_id,started_at,status,"
                        + "records_received,records_accepted,records_rejected,records_inserted,records_updated,"
                        + "records_unchanged,occupancy_inserted) VALUES(?,?,?,now(),'RUNNING',0,0,0,0,0,0,0)",
                UUID.randomUUID(), sourceId, "lock-" + UUID.randomUUID());
        var skipped = importService.importConfigured(IzelmanSourceKeys.OPEN, false);
        assertThat(skipped.status()).isEqualTo(MunicipalSyncRunStatus.SKIPPED);
    }

    private List<String> listedRoadside() {
        return roadsideDiscovery.nearby(38.435, 27.143, 5_000, 20, Set.of()).stream()
                .map(segment -> segment.displayName()).toList();
    }

    private int activeFacilities(String sourceKey) {
        return jdbc.queryForObject("SELECT count(*) FROM municipal_parking_facilities "
                + "WHERE primary_source_key=? AND active", Integer.class, sourceKey);
    }

    private static Path roadsideFile(String name, String... streets) throws Exception {
        StringBuilder csv = new StringBuilder(
                "OTOPARK_ADI,ILCE,MAHALLE,ADRES_VEYA_TARIF,ACILIS_SAATI,KAPANIS_SAATI,KAPASITE,ENLEM,BOYLAM\n");
        for (String street : streets) {
            csv.append(street).append(",Konak,Alsancak,").append(street).append(",08:00,20:00,35,38.435000,27.143000\n");
        }
        return Files.writeString(INPUT_DIR.resolve(name), csv);
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class FixedClockConfiguration {
        @Bean
        @Primary
        Clock izelmanImportTestClock() {
            return Clock.fixed(TEST_NOW, ZoneOffset.UTC);
        }
    }

    private static Path createInputDir() {
        try {
            Path dir = Files.createTempDirectory("izelman-it-");
            Path fixtures = Path.of("src/test/resources/fixtures/municipal/izelman").toAbsolutePath();
            if (!Files.isDirectory(fixtures)) {
                fixtures = Path.of("services/parking-service/src/test/resources/fixtures/municipal/izelman")
                        .toAbsolutePath();
            }
            for (String key : IzelmanSourceKeys.ALL) {
                Files.copy(fixtures.resolve(key + ".csv"), dir.resolve(key + ".csv"));
            }
            return dir;
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }
}
