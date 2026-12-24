package com.parkio.parking.infrastructure.persistence.municipal;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.parkio.parking.application.MunicipalFacilityIngestWriter;
import com.parkio.parking.application.MunicipalFacilitySyncService;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalSourceLinkRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalTimestampProvenance;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.anpark.AnparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.ispark.IsparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.osm.OsmGeofabrikSourceKeys;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * What a run of a city's feed costs, and what it writes, when most of its car parks show the values of their records
 * already: together they cost a fixed number of statements and get what a write one by one gives them.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class MunicipalFeedStatementsPostgresIT {

    private static final String SOURCE = IsparkMunicipalParkingAdapter.SOURCE_KEY;
    private static final Instant FIRST_RUN = Instant.parse("2026-12-20T10:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_municipal_feed_statements_it")
            .withUsername("parkio")
            .withPassword("parkio")
            .withCommand("postgres", "-c", "fsync=off", "-c", "shared_preload_libraries=pg_stat_statements");

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.municipal.enabled", () -> "true");
    }

    @Autowired private MunicipalDataSourceRepository sources;
    @Autowired private MunicipalSourceSyncRunRepository runs;
    @Autowired private MunicipalFacilityIngestWriter writer;
    @Autowired private MunicipalFacilityRepository facilities;
    @Autowired private MunicipalSourceLinkRepository links;
    @Autowired private OsmImportSupportRepository reconciliation;
    @Autowired private JdbcTemplate jdbc;

    private int run;

    @BeforeAll
    static void countStatements(@Autowired JdbcTemplate jdbc) {
        jdbc.execute("CREATE EXTENSION IF NOT EXISTS pg_stat_statements");
    }

    @BeforeEach
    void noCarParks() {
        jdbc.execute("TRUNCATE municipal_parking_facilities, municipal_source_sync_runs CASCADE");
    }

    @Test
    void aRunInWhichNothingChangedCostsTheSameForTenCarParksAndForAHundred() {
        sync(10);
        long forTen = statementsOf(() -> assertThat(sync(10).recordsUnchanged()).isEqualTo(10));
        sync(100);

        long forAHundred = statementsOf(() -> assertThat(sync(100).recordsUnchanged()).isEqualTo(100));

        assertThat(forAHundred).as("statements for 100 car parks").isEqualTo(forTen);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM municipal_occupancy_snapshots", Integer.class))
                .as("every run keeps its readings").isEqualTo(10 + 10 + 100 + 100);
    }

    /** A city's record holds the free places too, so its hash changes with them. */
    @Test
    void aRunInWhichOnlyTheFreePlacesChangedCostsTheSameToo() {
        syncWithFreePlaces(10, 60);
        long forTen = statementsOf(() -> syncWithFreePlaces(10, 59));
        syncWithFreePlaces(100, 58);

        long forAHundred = statementsOf(() -> {
            MunicipalSyncResult result = syncWithFreePlaces(100, 57);
            assertThat(List.of(result.recordsUpdated(), result.occupancyInserted())).containsExactly(100, 100);
        });

        assertThat(forAHundred).as("statements for 100 car parks").isEqualTo(forTen);
        assertThat(jdbc.queryForMap("""
                SELECT count(*) AS links, count(DISTINCT l.raw_record_hash) AS hashes, min(l.last_seen_at) AS seen,
                       max(f.version) AS version, min(f.updated_at) AS written, max(f.updated_at) AS written_last
                FROM municipal_facility_source_links l JOIN municipal_parking_facilities f ON f.id = l.facility_id
                """)).as("every link is seen in this run, and no car park is written again")
                .containsEntry("links", 100L).containsEntry("hashes", 100L)
                .containsEntry("seen", Timestamp.from(at(3)))
                .containsEntry("version", 0L)
                .containsEntry("written", Timestamp.from(at(0)))
                .containsEntry("written_last", Timestamp.from(at(2)));
    }

    /** The two ways must not differ in a single column: a record takes one or the other from run to run. */
    @Test
    void whatARunWritesTogetherIsWhatItWritesOneByOne() {
        List<NormalizedMunicipalFacility> first = new ArrayList<>(IntStream.range(0, 3)
                .mapToObj(MunicipalFeedStatementsPostgresIT::carPark).toList());
        first.add(new NormalizedMunicipalFacility("yalnız", null, MunicipalFacilityType.UNKNOWN, "İçi \"boş\" \\ 'ö'",
                null, 40.98765432109876, 29.000000000000004, null, MunicipalAccessClassification.UNKNOWN,
                Map.of(), "hash"));
        List<NormalizedMunicipalFacility> next = first.stream().map(carPark -> new NormalizedMunicipalFacility(
                carPark.externalId(), carPark.operatorName(), carPark.facilityType(), carPark.displayName(),
                carPark.addressText(), carPark.latitude(), carPark.longitude(), carPark.capacityTotal(),
                carPark.accessClassification(),
                Map.of("isOpen", true, "ücret", 12.50, "tarife", Map.of("saat", 3, "gün", "çarşamba \"1\"")),
                carPark.rawRecordHash() + "-2")).toList();
        // Nanoseconds: the database keeps microseconds, and both ways have to round alike.
        Instant fetched = Instant.parse("2026-12-20T10:05:00.123456789Z");
        Map<String, NormalizedMunicipalOccupancy> readings = Map.of(
                "park-0", new NormalizedMunicipalOccupancy("park-0", null, fetched,
                        MunicipalTimestampProvenance.FETCH, 100, 40, 60, MunicipalOccupancyFreshness.LIVE, "r-0"),
                "park-1", new NormalizedMunicipalOccupancy("park-1", Instant.parse("2026-12-20T10:03:07.9999996Z"),
                        fetched, MunicipalTimestampProvenance.SOURCE, null, null, null,
                        MunicipalOccupancyFreshness.UNAVAILABLE, "r-1"));
        UUID together = sources.requireBySourceKey(SOURCE).id();
        UUID oneByOne = sources.requireBySourceKey(AnparkMunicipalParkingAdapter.SOURCE_KEY).id();
        UUID togetherRun = runs.tryStart(together, "together", FIRST_RUN).orElseThrow();
        UUID oneByOneRun = runs.tryStart(oneByOne, "one-by-one", FIRST_RUN).orElseThrow();
        for (NormalizedMunicipalFacility carPark : first) {
            writer.persistLiveAdapterFacility(together, togetherRun, SOURCE, carPark, null, FIRST_RUN);
            writer.persistLiveAdapterFacility(
                    oneByOne, oneByOneRun, AnparkMunicipalParkingAdapter.SOURCE_KEY, carPark, null, FIRST_RUN);
        }
        jdbc.update("DELETE FROM municipal_facility_field_provenance WHERE field_name='NAME'");
        jdbc.update("UPDATE municipal_facility_field_provenance SET source_record_id='old' "
                + "WHERE field_name='COORDINATES'");

        Map<String, MunicipalFacilityIngestWriter.FacilityPersistResult> written =
                writer.persistUnchangedFacilities(together, togetherRun, SOURCE, next, readings, fetched);
        Map<String, MunicipalFacilityIngestWriter.FacilityPersistResult> expected = next.stream().collect(
                Collectors.toMap(NormalizedMunicipalFacility::externalId, carPark -> writer.persistLiveAdapterFacility(
                        oneByOne, oneByOneRun, AnparkMunicipalParkingAdapter.SOURCE_KEY, carPark,
                        readings.get(carPark.externalId()), fetched)));

        assertThat(written.keySet()).isEqualTo(expected.keySet());
        expected.forEach((id, result) -> assertThat(written.get(id)).as(id).usingRecursiveComparison()
                .ignoringFields("facilityId").isEqualTo(result));
        for (String rows : List.of("""
                SELECT l.external_id, l.source_name, l.source_latitude, l.source_longitude, l.source_metadata_json,
                       l.raw_record_hash, l.first_seen_at, l.last_seen_at, l.last_successful_sync_at, l.active,
                       l.created_at, l.updated_at, f.active AS shown
                FROM municipal_facility_source_links l JOIN municipal_parking_facilities f ON f.id = l.facility_id
                WHERE l.source_id = ? ORDER BY l.external_id
                """, """
                SELECT l.external_id, l.facility_id = o.facility_id AS same, r.correlation_id IS NOT NULL AS run,
                       o.source_observed_at, o.fetched_at, o.timestamp_provenance, o.capacity_total,
                       o.occupied_spaces, o.available_spaces, o.occupancy_status, o.raw_record_hash, o.created_at
                FROM municipal_occupancy_snapshots o
                JOIN municipal_facility_source_links l ON l.id = o.source_link_id
                JOIN municipal_source_sync_runs r ON r.id = o.sync_run_id AND r.source_id = o.source_id
                WHERE o.source_id = ? ORDER BY l.external_id
                """, """
                SELECT l.external_id, p.field_name, p.source_record_id, p.fetch_ts, p.source_age_class,
                       p.confidence_or_review_state, p.selection_reason, p.last_selected_at, p.version
                FROM municipal_facility_field_provenance p
                JOIN municipal_facility_source_links l ON l.facility_id = p.facility_id
                WHERE l.source_id = ? ORDER BY l.external_id, p.field_name
                """)) {
            assertThat(jdbc.queryForList(rows, together)).isNotEmpty().isEqualTo(jdbc.queryForList(rows, oneByOne));
        }
        assertThat(writer.persistUnchangedFacilities(together, togetherRun, SOURCE, next, readings, fetched).values())
                .as("a reading that is stored already").hasSize(4)
                .noneMatch(MunicipalFacilityIngestWriter.FacilityPersistResult::occupancyInserted);
    }

    @Test
    void aCarParkWithAnotherValueIsWrittenAndTheOthersAreNot() {
        List<Function<NormalizedMunicipalFacility, NormalizedMunicipalFacility>> changes = List.of(
                c -> with(c, "Başka", c.facilityType(), c.displayName(), c.addressText(), c.latitude(), c.longitude(),
                        c.capacityTotal(), c.accessClassification()),
                c -> with(c, c.operatorName(), MunicipalFacilityType.ON_STREET, c.displayName(), c.addressText(),
                        c.latitude(), c.longitude(), c.capacityTotal(), c.accessClassification()),
                c -> with(c, c.operatorName(), c.facilityType(), "Başka", c.addressText(), c.latitude(),
                        c.longitude(), c.capacityTotal(), c.accessClassification()),
                c -> with(c, c.operatorName(), c.facilityType(), c.displayName(), null, c.latitude(), c.longitude(),
                        c.capacityTotal(), c.accessClassification()),
                c -> with(c, c.operatorName(), c.facilityType(), c.displayName(), c.addressText(), 40.5,
                        c.longitude(), c.capacityTotal(), c.accessClassification()),
                c -> with(c, c.operatorName(), c.facilityType(), c.displayName(), c.addressText(), c.latitude(), 28.5,
                        c.capacityTotal(), c.accessClassification()),
                c -> with(c, c.operatorName(), c.facilityType(), c.displayName(), c.addressText(), c.latitude(),
                        c.longitude(), null, c.accessClassification()),
                c -> with(c, c.operatorName(), c.facilityType(), c.displayName(), c.addressText(), c.latitude(),
                        c.longitude(), c.capacityTotal(), MunicipalAccessClassification.CUSTOMERS));
        // Each on top of the ones before it, so that a run finds the car park with exactly one other value.
        sync(2);
        NormalizedMunicipalFacility changed = carPark(0);
        for (int i = 0; i < changes.size(); i++) {
            changed = changes.get(i).apply(changed);

            sync(List.of(changed, carPark(1)), readings(2));

            assertThat(shown("park-0")).as("change %s", i).containsExactly(changed.operatorName(),
                    changed.facilityType().name(), changed.displayName(), changed.addressText(), changed.latitude(),
                    changed.longitude(), changed.capacityTotal(), changed.accessClassification().name());
            assertThat(version("park-0")).isEqualTo(i + 1);
        }
        assertThat(version("park-1")).isZero();
    }

    @Test
    void aCarParkThatWasGoneIsShownAgain() {
        sync(3);
        jdbc.update("UPDATE municipal_facility_source_links SET active=false WHERE external_id='park-0'");
        jdbc.update("UPDATE municipal_parking_facilities SET active=false WHERE display_name='Otopark 0'");
        jdbc.update("UPDATE municipal_parking_facilities SET active=false WHERE display_name='Otopark 1'");

        assertThat(sync(3).recordsReactivated()).isEqualTo(1);

        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM municipal_facility_source_links l
                JOIN municipal_parking_facilities f ON f.id = l.facility_id WHERE l.active AND f.active
                """, Integer.class)).isEqualTo(3);
    }

    /** The stricter access of a linked OSM record stays, and goes when OSM no longer says it. */
    @Test
    void aCarParkThatOsmHasASayInIsWrittenWhenTheSayChanges() {
        sync(2);
        UUID osm = sources.requireBySourceKey(OsmGeofabrikSourceKeys.SOURCE_KEY).id();
        UUID carPark = facility("park-0");
        links.upsert(carPark, osm, osm("private"), FIRST_RUN);
        sync(2);
        assertThat(shown("park-0")).endsWith("PRIVATE");
        int written = version("park-0");
        sync(2);
        assertThat(version("park-0")).as("nothing changed").isEqualTo(written);

        links.upsert(carPark, osm, osm("yes"), FIRST_RUN);
        sync(2);

        assertThat(shown("park-0")).endsWith("PUBLIC");

        links.upsert(carPark, osm, osm("private"), FIRST_RUN);
        sync(2);
        jdbc.update("UPDATE municipal_facility_source_links SET active=false WHERE source_id=?", osm);
        sync(2);
        assertThat(shown("park-0")).as("OSM no longer lists it").endsWith("PUBLIC");
        assertThat(version("park-1")).isZero();
    }

    /** One record's write follows the other's, in the order of the feed: the later one is what the car park shows. */
    @Test
    void aCarParkWithTwoRecordsShowsTheLaterOneAfterEveryRun() {
        sync(3);
        jdbc.update("UPDATE municipal_facility_source_links SET facility_id=? WHERE external_id='park-1'",
                facility("park-0"));

        for (int i = 0; i < 3; i++) {
            assertThat(sync(3).occupancyInserted()).isEqualTo(3);
            assertThat(shown("park-0")).contains("Otopark 1");
        }
    }

    @Test
    void aRecordListedTwiceHasOneReading() {
        List<NormalizedMunicipalFacility> feed = List.of(carPark(0), carPark(0), carPark(1));
        sync(feed, readings(2));

        MunicipalSyncResult result = sync(feed, readings(2));

        assertThat(List.of(result.recordsUnchanged(), result.occupancyInserted())).containsExactly(3, 2);
    }

    @Test
    void aReadingTheDatabaseRefusesCostsOnlyItsOwnRecord() {
        sync(3);
        List<NormalizedMunicipalOccupancy> readings = new ArrayList<>(readings(3));
        readings.set(1, new NormalizedMunicipalOccupancy("park-1", null, at(run),
                MunicipalTimestampProvenance.FETCH, 100, 101, -1, MunicipalOccupancyFreshness.LIVE, "refused"));

        MunicipalSyncResult result = sync(carParks(3), readings);

        assertThat(List.of(result.recordsRejected(), result.recordsUnchanged(), result.occupancyInserted()))
                .containsExactly(1, 2, 2);
        assertThat(jdbc.queryForList("SELECT external_id FROM municipal_facility_source_links WHERE last_seen_at = ? "
                + "ORDER BY external_id", String.class, Timestamp.from(at(1))))
                .containsExactly("park-0", "park-2");
    }

    private static Instant at(int run) {
        return FIRST_RUN.plus(Duration.ofMinutes(5L * run));
    }

    private MunicipalSyncResult sync(int carParks) {
        return sync(carParks(carParks), readings(carParks));
    }

    private MunicipalSyncResult syncWithFreePlaces(int carParks, int free) {
        List<NormalizedMunicipalFacility> records = carParks(carParks).stream().map(c ->
                new NormalizedMunicipalFacility(c.externalId(), c.operatorName(), c.facilityType(), c.displayName(),
                        c.addressText(), c.latitude(), c.longitude(), c.capacityTotal(), c.accessClassification(),
                        c.sourceMetadata(), c.rawRecordHash() + "-" + free)).toList();
        return sync(records, IntStream.range(0, carParks).mapToObj(i -> new NormalizedMunicipalOccupancy(
                "park-" + i, null, at(run), MunicipalTimestampProvenance.FETCH, 100, 100 - free, free,
                MunicipalOccupancyFreshness.LIVE, "hash-" + i + "-" + free)).toList());
    }

    /** Half a microsecond is rounded up in a parameter and to the even one in the text of the readings together. */
    @Test
    void theReadingsOfARunHaveOneTimeHoweverTheyAreWritten() {
        sync(2);
        NormalizedMunicipalFacility oneByOne = with(carPark(0), "Başka", MunicipalFacilityType.OFF_STREET, "Otopark 0",
                "Cadde 0", 41.0, 29.0, 100, MunicipalAccessClassification.PUBLIC);
        Clock halfAMicrosecond = Clock.fixed(at(run).plusNanos(500), ZoneOffset.UTC);

        new MunicipalFacilitySyncService(List.of(new Feed(List.of(oneByOne, carPark(1)), readings(2))), sources, runs,
                writer, reconciliation, halfAMicrosecond).sync(SOURCE);

        assertThat(jdbc.queryForList("SELECT fetched_at FROM municipal_occupancy_snapshots WHERE fetched_at >= ?",
                Timestamp.class, Timestamp.from(at(run)))).hasSize(2).containsOnly(Timestamp.from(at(run)));
    }

    /** Runs the feed five minutes after the run before. */
    private MunicipalSyncResult sync(
            List<NormalizedMunicipalFacility> carParks, List<NormalizedMunicipalOccupancy> readings) {
        Clock now = Clock.fixed(at(run++), ZoneOffset.UTC);
        return new MunicipalFacilitySyncService(
                List.of(new Feed(carParks, readings)), sources, runs, writer, reconciliation, now).sync(SOURCE);
    }

    private long statementsOf(Runnable work) {
        jdbc.queryForList("SELECT pg_stat_statements_reset()");
        work.run();
        return jdbc.queryForObject("SELECT COALESCE(sum(calls), 0) FROM pg_stat_statements "
                + "WHERE query ILIKE '%municipal\\_%'", Long.class);
    }

    private UUID facility(String externalId) {
        return jdbc.queryForObject("SELECT facility_id FROM municipal_facility_source_links WHERE external_id = ?",
                UUID.class, externalId);
    }

    private int version(String externalId) {
        return jdbc.queryForObject("SELECT version FROM municipal_parking_facilities WHERE id = ?", Integer.class,
                facility(externalId));
    }

    private List<Object> shown(String externalId) {
        return jdbc.queryForObject("""
                SELECT operator_name, facility_type, display_name, address_text, latitude, longitude, capacity_total,
                       access_classification
                FROM municipal_parking_facilities WHERE id = ?
                """, (rs, row) -> Arrays.asList(rs.getObject(1), rs.getObject(2), rs.getObject(3), rs.getObject(4),
                rs.getObject(5), rs.getObject(6), rs.getObject(7), rs.getObject(8)), facility(externalId));
    }

    private static NormalizedMunicipalFacility osm(String access) {
        return new NormalizedMunicipalFacility("way/1", null, MunicipalFacilityType.UNKNOWN, "Osm", null, 41.0, 29.0,
                null, MunicipalAccessClassification.UNKNOWN, Map.of("tags", Map.of("access", access)), access);
    }

    private static List<NormalizedMunicipalFacility> carParks(int count) {
        return IntStream.range(0, count).mapToObj(MunicipalFeedStatementsPostgresIT::carPark).toList();
    }

    private static NormalizedMunicipalFacility carPark(int i) {
        return new NormalizedMunicipalFacility("park-" + i, "ISPARK", MunicipalFacilityType.OFF_STREET, "Otopark " + i,
                "Cadde " + i, 41.0 + i * 0.001, 29.0, 100, MunicipalAccessClassification.PUBLIC,
                Map.of("district", "Fatih"), "hash-" + i);
    }

    private static NormalizedMunicipalFacility with(
            NormalizedMunicipalFacility carPark, String operator, MunicipalFacilityType type, String name,
            String address, double latitude, double longitude, Integer capacity, MunicipalAccessClassification access) {
        return new NormalizedMunicipalFacility(carPark.externalId(), operator, type, name, address, latitude, longitude,
                capacity, access, carPark.sourceMetadata(), carPark.rawRecordHash());
    }

    private List<NormalizedMunicipalOccupancy> readings(int count) {
        return IntStream.range(0, count).mapToObj(i -> new NormalizedMunicipalOccupancy("park-" + i, null, at(run),
                MunicipalTimestampProvenance.FETCH, 100, 40, 60, MunicipalOccupancyFreshness.LIVE, "reading-" + i))
                .toList();
    }

    /** A city that lists these car parks with these readings. */
    private record Feed(List<NormalizedMunicipalFacility> carParks, List<NormalizedMunicipalOccupancy> readings)
            implements MunicipalParkingSourceAdapter {

        @Override
        public String sourceKey() {
            return SOURCE;
        }

        @Override
        public JsonNode fetch() {
            ArrayNode payload = new ObjectMapper().createArrayNode();
            carParks.forEach(carPark -> payload.addObject().put("id", carPark.externalId()));
            return payload;
        }

        @Override
        public SchemaFingerprint validateContract(JsonNode payload) {
            return SchemaFingerprint.fromArray(payload);
        }

        @Override
        public List<NormalizedMunicipalFacility> normalizeFacilities(JsonNode payload, Instant fetchedAt) {
            return carParks;
        }

        @Override
        public List<NormalizedMunicipalOccupancy> normalizeOccupancy(JsonNode payload, Instant fetchedAt) {
            return readings.stream().map(reading -> new NormalizedMunicipalOccupancy(reading.externalId(),
                    reading.sourceObservedAt(), fetchedAt, reading.timestampProvenance(), reading.capacityTotal(),
                    reading.occupiedSpaces(), reading.availableSpaces(), reading.occupancyStatus(),
                    reading.rawRecordHash())).toList();
        }
    }
}
