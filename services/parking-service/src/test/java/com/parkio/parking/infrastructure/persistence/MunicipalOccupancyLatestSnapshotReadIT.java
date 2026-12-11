package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.Snapshot;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * The facility-list occupancy reads return the newest snapshot of each listed facility and read one
 * snapshot per facility for it, however long the stored history is.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class MunicipalOccupancyLatestSnapshotReadIT {
    private static final Instant NEWEST = Instant.parse("2026-11-02T10:00:00Z");
    private static final int HISTORY = 400;
    private static final int FACILITIES = 30;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_occ_latest_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired MunicipalOccupancySnapshotRepositoryAdapter snapshots;
    @Autowired MunicipalQualityReportQueryAdapter qualityReport;
    @Autowired JdbcClient jdbc;
    @Autowired PlatformTransactionManager transactionManager;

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
    }

    @BeforeEach
    void clean() {
        jdbc.sql("DELETE FROM municipal_occupancy_snapshots").update();
        jdbc.sql("DELETE FROM municipal_source_sync_runs").update();
        jdbc.sql("DELETE FROM municipal_facility_source_links").update();
        jdbc.sql("DELETE FROM municipal_parking_facilities").update();
    }

    @Test
    void latestForFacilitiesReadsOneSnapshotPerFacility() {
        List<UUID> withHistory = new ArrayList<>();
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i, true), NEWEST, i);
            withHistory.add(facility);
        }
        UUID withoutSnapshots = insertFacility(FACILITIES + 1);
        insertLink(withoutSnapshots, MunicipalSourceIdentity.IZUM, "izum-empty", true);
        analyze();
        List<UUID> asked = new ArrayList<>(withHistory);
        asked.add(withoutSnapshots);
        asked.add(UUID.randomUUID());

        Measured<Map<UUID, Snapshot>> read = measure(() -> snapshots.latestForFacilities(asked));

        assertThat(read.result()).containsOnlyKeys(withHistory);
        for (int i = 1; i <= FACILITIES; i++) {
            Snapshot newest = read.result().get(withHistory.get(i - 1));
            assertThat(newest.fetchedAt()).isEqualTo(NEWEST);
            assertThat(newest.occupiedSpaces()).isEqualTo(HISTORY);
            assertThat(newest.availableSpaces()).isEqualTo(i);
            assertThat(newest.capacityTotal()).isEqualTo(1000);
            assertThat(newest.sourceAgeSeconds()).isNull();
            assertThat(newest.valid()).isTrue();
            assertThat(newest.available()).isTrue();
        }
        assertThat(read.snapshotRowsRead())
                .as("snapshot rows read for %d facilities holding %d snapshots each", FACILITIES, HISTORY)
                .isLessThanOrEqualTo(asked.size());
    }

    @Test
    void latestForFacilitiesAndSourceKeyReadsOneSnapshotPerLinkOfThatSource() {
        Instant izumNewest = NEWEST.minusSeconds(3600);
        List<UUID> izumOnly = new ArrayList<>();
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i, true), izumNewest, i);
            izumOnly.add(facility);
        }
        // Linked to both sources: the İSPARK reading is the newer one, and only the İZUM one is asked for.
        UUID both = insertFacility(100);
        seedHistory(insertLink(both, MunicipalSourceIdentity.ISPARK, "ispark-100", true), NEWEST, 500);
        seedHistory(insertLink(both, MunicipalSourceIdentity.IZUM, "izum-100", true), izumNewest, 100);
        UUID isparkOnly = insertFacility(101);
        seedHistory(insertLink(isparkOnly, MunicipalSourceIdentity.ISPARK, "ispark-101", true), NEWEST, 501);
        UUID inactiveLink = insertFacility(102);
        seedHistory(insertLink(inactiveLink, MunicipalSourceIdentity.IZUM, "izum-102", false), izumNewest, 102);
        analyze();
        List<UUID> asked = new ArrayList<>(izumOnly);
        asked.addAll(List.of(both, isparkOnly, inactiveLink, UUID.randomUUID()));

        Measured<Map<UUID, Snapshot>> read =
                measure(() -> snapshots.latestForFacilitiesAndSourceKey(asked, MunicipalSourceIdentity.IZUM));

        List<UUID> expected = new ArrayList<>(izumOnly);
        expected.add(both);
        assertThat(read.result()).containsOnlyKeys(expected);
        assertThat(read.result().get(both).fetchedAt()).isEqualTo(izumNewest);
        assertThat(read.result().get(both).availableSpaces()).isEqualTo(100);
        for (int i = 1; i <= FACILITIES; i++) {
            Snapshot newest = read.result().get(izumOnly.get(i - 1));
            assertThat(newest.fetchedAt()).isEqualTo(izumNewest);
            assertThat(newest.occupiedSpaces()).isEqualTo(HISTORY);
            assertThat(newest.availableSpaces()).isEqualTo(i);
        }
        assertThat(read.snapshotRowsRead())
                .as("snapshot rows read for %d facilities holding %d snapshots per link", asked.size(), HISTORY)
                .isLessThanOrEqualTo(asked.size());
    }

    /**
     * A link moved to another facility keeps the readings it stored for the first one. The public explore
     * batch picks what the single read picks: each facility's own newest reading through a link that is
     * still active. The link-following batch of the signed-in list answers differently here.
     */
    @Test
    void latestRecordedForFacilitiesAndSourceKeyPicksWhatTheSingleReadPicksAfterALinkMoved() {
        String ispark = MunicipalSourceIdentity.ISPARK;
        List<UUID> asked = new ArrayList<>();
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            seedHistory(insertLink(facility, ispark, "ispark-" + i, true), NEWEST, i);
            asked.add(facility);
        }
        UUID movedFrom = insertFacility(100);
        UUID movedTo = insertFacility(101);
        UUID moved = insertLink(movedFrom, ispark, "ispark-moved", true);
        seedHistory(moved, NEWEST, 100);
        jdbc.sql("UPDATE municipal_facility_source_links SET facility_id = :to WHERE id = :id")
                .param("to", movedTo).param("id", moved).update();
        UUID inactiveLink = insertFacility(102);
        seedHistory(insertLink(inactiveLink, ispark, "ispark-102", false), NEWEST, 102);
        analyze();
        asked.addAll(List.of(movedFrom, movedTo, UUID.randomUUID()));
        List<UUID> all = new ArrayList<>(asked);
        all.add(inactiveLink);

        Map<UUID, Snapshot> single = new HashMap<>();
        for (UUID id : all) {
            snapshots.latestForFacilityAndSourceKey(id, ispark).ifPresent(snapshot -> single.put(id, snapshot));
        }

        assertThat(single).containsKey(movedFrom).doesNotContainKeys(movedTo, inactiveLink);
        assertThat(single.get(movedFrom).availableSpaces()).isEqualTo(100);
        assertThat(snapshots.latestRecordedForFacilitiesAndSourceKey(all, ispark)).isEqualTo(single);
        assertThat(snapshots.latestForFacilitiesAndSourceKey(all, ispark))
                .as("the link-following batch the explore page read before")
                .doesNotContainKey(movedFrom)
                .containsKey(movedTo);
        // A facility whose only link of the source is inactive costs its whole history, as the single read
        // does; the others one row each.
        Measured<Map<UUID, Snapshot>> read =
                measure(() -> snapshots.latestRecordedForFacilitiesAndSourceKey(asked, ispark));
        assertThat(read.result()).hasSize(FACILITIES + 1);
        assertThat(read.snapshotRowsRead())
                .as("snapshot rows read for %d facilities holding %d snapshots each", asked.size(), HISTORY)
                .isLessThanOrEqualTo(asked.size());
    }

    @Test
    void anInactiveSourceHasNoLatestSnapshots() {
        UUID facility = insertFacility(1);
        seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-1", true), NEWEST, 1);

        new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
            jdbc.sql("UPDATE municipal_data_sources SET active = false WHERE source_key = :key")
                    .param("key", MunicipalSourceIdentity.IZUM).update();

            assertThat(snapshots.latestForFacilitiesAndSourceKey(List.of(facility), MunicipalSourceIdentity.IZUM))
                    .isEmpty();
            assertThat(snapshots.latestForFacilities(List.of(facility))).containsOnlyKeys(facility);
            status.setRollbackOnly();
        });
    }

    @Test
    void bothReadsPlanOneIndexProbePerFacility() {
        List<UUID> asked = new ArrayList<>();
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i, true), NEWEST, i);
            if (i % 3 == 0) {
                seedHistory(insertLink(facility, MunicipalSourceIdentity.ISPARK, "ispark-" + i, true), NEWEST, i);
            }
            asked.add(facility);
        }
        seedLinkedFacilitiesWithoutSnapshots(5_000);
        analyze();

        List<String> latest = explain(
                MunicipalOccupancySnapshotRepositoryAdapter.LATEST_FOR_FACILITIES_SQL, asked, null);
        List<String> latestOfSource = explain(
                MunicipalOccupancySnapshotRepositoryAdapter.LATEST_FOR_FACILITIES_AND_SOURCE_KEY_SQL,
                asked, MunicipalSourceIdentity.IZUM);

        assertThat(snapshotScans(latest)).singleElement().asString()
                .contains("Index Scan using idx_municipal_occupancy_snapshots_facility_fetched")
                .containsPattern("\\(actual rows=1 loops=" + asked.size() + "\\)");
        assertThat(snapshotScans(latestOfSource)).singleElement().asString()
                .contains("Index Scan Backward using uq_municipal_occupancy_snapshots_dedupe")
                .containsPattern("\\(actual rows=1 loops=" + asked.size() + "\\)");
    }

    /**
     * The operator quality report buckets the newest İZUM snapshot of every active facility, and the
     * district projection reads it too. Both read one snapshot per facility that has one, not the
     * stored history, and the buckets equal those of a full {@code DISTINCT ON} scan.
     */
    @Test
    void qualityReportReadsOneSnapshotPerActiveFacilityAndMatchesAFullScan() {
        List<UUID> live = new ArrayList<>();
        List<UUID> aging = new ArrayList<>();
        List<UUID> stale = new ArrayList<>();
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            Instant newest = switch (i % 3) {
                case 0 -> NEWEST.minusSeconds(3_600);
                case 1 -> NEWEST.minusSeconds(600);
                default -> NEWEST;
            };
            seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i, true), newest, i);
            (i % 3 == 0 ? stale : i % 3 == 1 ? aging : live).add(facility);
        }
        UUID inactive = insertFacility(FACILITIES + 1);
        seedHistory(insertLink(inactive, MunicipalSourceIdentity.IZUM, "izum-inactive", true), NEWEST, 7);
        jdbc.sql("UPDATE municipal_parking_facilities SET active = false WHERE id = :id")
                .param("id", inactive).update();
        seedLinkedFacilitiesWithoutSnapshots(5_000);
        jdbc.sql("ANALYZE municipal_parking_facilities").update();
        analyze();
        Instant now = NEWEST.plusSeconds(60);

        var buckets = measure(() -> qualityReport.countIzumFreshnessBuckets(300, 900, now));
        var projections = measure(() -> qualityReport.listActiveFacilityProjections(10_000, 300, 900, now));

        Map<String, Long> fullScan = jdbc.sql("""
                WITH latest AS (
                    SELECT DISTINCT ON (o.facility_id)
                           o.facility_id, o.fetched_at, o.available_spaces, o.occupancy_status
                    FROM municipal_occupancy_snapshots o
                    JOIN municipal_data_sources s ON s.id = o.source_id
                    JOIN municipal_parking_facilities f ON f.id = o.facility_id AND f.active = TRUE
                    WHERE s.source_key = :izumKey
                    ORDER BY o.facility_id, o.fetched_at DESC
                )
                SELECT
                    count(*) FILTER (WHERE fetched_at >= :agingCutoff) AS live,
                    count(*) FILTER (WHERE fetched_at < :agingCutoff AND fetched_at >= :staleCutoff) AS aging,
                    count(*) FILTER (WHERE fetched_at < :staleCutoff) AS stale,
                    count(*) FILTER (WHERE fetched_at >= :staleCutoff AND available_spaces IS NOT NULL
                                       AND occupancy_status <> 'UNAVAILABLE') AS exposed,
                    count(*) AS total
                FROM latest
                """)
                .param("izumKey", MunicipalSourceIdentity.IZUM)
                .param("agingCutoff", Timestamp.from(now.minusSeconds(300)))
                .param("staleCutoff", Timestamp.from(now.minusSeconds(900)))
                .query((rs, row) -> Map.of(
                        "live", rs.getLong("live"), "aging", rs.getLong("aging"), "stale", rs.getLong("stale"),
                        "exposed", rs.getLong("exposed"), "total", rs.getLong("total")))
                .single();
        assertThat(buckets.result().live()).isEqualTo(live.size()).isEqualTo(fullScan.get("live"));
        assertThat(buckets.result().aging()).isEqualTo(aging.size()).isEqualTo(fullScan.get("aging"));
        assertThat(buckets.result().stale()).isEqualTo(stale.size()).isEqualTo(fullScan.get("stale"));
        assertThat(buckets.result().total()).isEqualTo(FACILITIES).isEqualTo(fullScan.get("total"));
        assertThat(buckets.result().availabilityExposed())
                .isEqualTo(live.size() + aging.size()).isEqualTo(fullScan.get("exposed"));
        assertThat(projections.result()).hasSize(FACILITIES + 5_000);
        assertThat(projections.result()).filteredOn(p -> p.izumAvailabilityExposed())
                .hasSize(live.size() + aging.size());
        // Two per facility: the newest reading and the one after it, which the tie-breaker reads to see
        // that no other reading shares the newest time.
        assertThat(buckets.snapshotRowsRead())
                .as("snapshot rows read for %d facilities holding %d snapshots each", FACILITIES, HISTORY)
                .isLessThanOrEqualTo(2L * FACILITIES);
        assertThat(projections.snapshotRowsRead())
                .as("snapshot rows read by the district projection")
                .isLessThanOrEqualTo(2L * FACILITIES);
    }

    /**
     * Two readings of a facility can share the newest fetch time. The report takes the one with the
     * higher id; here the lower id is stored first, so the index order alone would return it.
     */
    @Test
    void qualityReportBreaksATieOnTheNewestFetchTimeByTheHigherId() {
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            UUID link = insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i, true);
            seedHistory(link, NEWEST.minusSeconds(120), i);
            insertSnapshot(link, UUID.fromString("00000000-0000-4000-8000-%012d".formatted(i)),
                    NEWEST, null, "UNAVAILABLE", "tie-lower-id");
            insertSnapshot(link, UUID.fromString("ffffffff-0000-4000-8000-%012d".formatted(i)),
                    NEWEST, 5, "LIVE", "tie-higher-id");
        }
        analyze();
        Instant now = NEWEST.plusSeconds(60);

        var buckets = qualityReport.countIzumFreshnessBuckets(300, 900, now);
        var projections = qualityReport.listActiveFacilityProjections(10_000, 300, 900, now);

        assertThat(buckets.live()).isEqualTo(FACILITIES);
        assertThat(buckets.availabilityExposed()).isEqualTo(FACILITIES);
        assertThat(projections).hasSize(FACILITIES)
                .allMatch(p -> p.izumAvailabilityExposed(), "the higher id's reading is exposed");
    }

    private List<String> explain(String sql, List<UUID> facilityIds, String sourceKey) {
        var statement = jdbc.sql("EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) " + sql)
                .param("facilityIds", facilityIds);
        if (sourceKey != null) {
            statement = statement.param("sourceKey", sourceKey);
        }
        List<String> plan = statement.query(String.class).list();
        System.out.println("EXPLAIN, " + facilityIds.size() + " facilities, " + HISTORY + " snapshots per link:\n"
                + String.join("\n", plan));
        return plan;
    }

    private static List<String> snapshotScans(List<String> plan) {
        return plan.stream().filter(line -> line.contains(" on municipal_occupancy_snapshots")).toList();
    }

    private record Measured<T>(T result, long snapshotRowsRead) {}

    /** Runs the read in one transaction and reports how many snapshot rows the database read for it. */
    private <T> Measured<T> measure(Supplier<T> read) {
        return new TransactionTemplate(transactionManager).execute(status -> {
            long before = snapshotRowsRead();
            T result = read.get();
            return new Measured<>(result, snapshotRowsRead() - before);
        });
    }

    /** Rows of the snapshot table read by sequential scans plus entries read from any of its indexes. */
    private long snapshotRowsRead() {
        return jdbc.sql("""
                SELECT pg_stat_get_xact_tuples_returned(t.oid)
                       + COALESCE((SELECT sum(pg_stat_get_xact_tuples_returned(i.indexrelid))
                                   FROM pg_index i WHERE i.indrelid = t.oid), 0)
                FROM pg_class t
                WHERE t.oid = 'municipal_occupancy_snapshots'::regclass
                """).query(Long.class).single();
    }

    private void analyze() {
        jdbc.sql("ANALYZE municipal_occupancy_snapshots").update();
        jdbc.sql("ANALYZE municipal_facility_source_links").update();
    }

    private UUID insertFacility(int index) {
        UUID id = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO municipal_parking_facilities(
                  id,operator_name,facility_type,access_classification,display_name,address_text,
                  latitude,longitude,location,capacity_total,active,lifecycle_state,created_at,updated_at)
                VALUES (:id,'Op','OFF_STREET','PUBLIC',:name,'Addr',
                  :lat,:lng,ST_SetSRID(ST_MakePoint(:lng,:lat),4326)::geography,1000,true,'ACTIVE',now(),now())
                """)
                .param("id", id)
                .param("name", "Facility " + index)
                .param("lat", 38.40)
                .param("lng", 27.10 + index * 0.0001)
                .update();
        return id;
    }

    private UUID insertLink(UUID facilityId, String sourceKey, String externalId, boolean active) {
        UUID id = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO municipal_facility_source_links(
                  id,facility_id,source_id,external_id,source_name,source_metadata_json,raw_record_hash,
                  first_seen_at,last_seen_at,last_successful_sync_at,active,created_at,updated_at)
                SELECT :id,:facility,id,:external,'facility','{}',:hash,
                  now(),now(),now(),:active,now(),now()
                FROM municipal_data_sources WHERE source_key=:sourceKey
                """)
                .param("id", id)
                .param("facility", facilityId)
                .param("external", externalId)
                .param("hash", externalId + "-v1")
                .param("active", active)
                .param("sourceKey", sourceKey)
                .update();
        return id;
    }

    /** Other facilities with one link each, so the link table has a realistic size for the planner. */
    private void seedLinkedFacilitiesWithoutSnapshots(int count) {
        jdbc.sql("""
                INSERT INTO municipal_parking_facilities(
                  id,operator_name,facility_type,access_classification,display_name,address_text,
                  latitude,longitude,location,capacity_total,active,lifecycle_state,created_at,updated_at)
                SELECT gen_random_uuid(),'Op','OFF_STREET','PUBLIC','Other ' || g,'Addr',
                  39.0, 30.0 + g * 0.0001,
                  ST_SetSRID(ST_MakePoint(30.0 + g * 0.0001, 39.0),4326)::geography,
                  10,true,'ACTIVE',now(),now()
                FROM generate_series(1, :count) AS g
                """).param("count", count).update();
        jdbc.sql("""
                INSERT INTO municipal_facility_source_links(
                  id,facility_id,source_id,external_id,source_name,source_metadata_json,raw_record_hash,
                  first_seen_at,last_seen_at,last_successful_sync_at,active,created_at,updated_at)
                SELECT gen_random_uuid(),f.id,s.id,'osm-' || f.id,'facility','{}','osm-v1',
                  now(),now(),now(),true,now(),now()
                FROM municipal_parking_facilities f
                CROSS JOIN municipal_data_sources s
                WHERE s.source_key = :sourceKey AND f.display_name LIKE 'Other %'
                """).param("sourceKey", MunicipalSourceIdentity.OSM).update();
    }

    /** One snapshot through the link, in the run of an existing snapshot of that link. */
    private void insertSnapshot(UUID linkId, UUID id, Instant fetchedAt, Integer available, String status,
                                String hash) {
        jdbc.sql("""
                INSERT INTO municipal_occupancy_snapshots(
                  id, facility_id, source_id, source_link_id, sync_run_id, source_observed_at, fetched_at,
                  timestamp_provenance, capacity_total, occupied_spaces, available_spaces,
                  occupancy_status, raw_record_hash, created_at)
                SELECT :id, l.facility_id, l.source_id, l.id,
                       (SELECT o.sync_run_id FROM municipal_occupancy_snapshots o WHERE o.source_link_id = l.id LIMIT 1),
                       NULL, CAST(:fetchedAt AS timestamptz), 'FETCH', 1000, NULL, CAST(:available AS integer),
                       :status, :hash, now()
                FROM municipal_facility_source_links l
                WHERE l.id = :link
                """)
                .param("id", id)
                .param("fetchedAt", Timestamp.from(fetchedAt))
                .param("available", available)
                .param("status", status)
                .param("hash", hash)
                .param("link", linkId)
                .update();
    }

    /**
     * {@link #HISTORY} snapshots through the link, two minutes apart and ending at {@code newest}. The
     * newest one carries {@code marker} as its free-space count; the older ones carry zero.
     */
    private void seedHistory(UUID linkId, Instant newest, int marker) {
        UUID runId = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO municipal_source_sync_runs(
                  id, source_id, correlation_id, started_at, completed_at, status,
                  records_received, records_accepted, records_rejected, records_inserted,
                  records_updated, records_unchanged, occupancy_inserted)
                SELECT :id, source_id, :correlation, now(), now(), 'SUCCESS', 1, 1, 0, 0, 0, 0, 1
                FROM municipal_facility_source_links WHERE id = :link
                """)
                .param("id", runId)
                .param("correlation", "seed-" + marker)
                .param("link", linkId)
                .update();
        jdbc.sql("""
                INSERT INTO municipal_occupancy_snapshots(
                  id, facility_id, source_id, source_link_id, sync_run_id, source_observed_at, fetched_at,
                  timestamp_provenance, capacity_total, occupied_spaces, available_spaces,
                  occupancy_status, raw_record_hash, created_at)
                SELECT gen_random_uuid(), l.facility_id, l.source_id, l.id, :run, NULL,
                       CAST(:newest AS timestamptz) - (:history - g) * interval '2 minutes',
                       'FETCH', 1000, g, CASE WHEN g = :history THEN :marker ELSE 0 END,
                       'LIVE', 'hash-' || g, now()
                FROM municipal_facility_source_links l
                CROSS JOIN generate_series(1, :history) AS g
                WHERE l.id = :link
                """)
                .param("run", runId)
                .param("newest", Timestamp.from(newest))
                .param("history", HISTORY)
                .param("marker", marker)
                .param("link", linkId)
                .update();
    }
}
