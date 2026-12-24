package com.parkio.parking.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;

import com.parkio.parking.application.MunicipalOccupancyRetentionService;
import com.parkio.parking.application.MunicipalOccupancyRetentionService.Result;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionBatch;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionStatementTimedOutException;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.testsupport.PostgisTestImages;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.io.ClassPathResource;
import org.springframework.jdbc.datasource.init.ScriptUtils;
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
 * A batch of the occupancy retention reads about as many snapshot rows as it deletes, however long the
 * stored history is and however old the newest snapshot of a facility and source is, and keeps the newest
 * snapshot of every facility and source.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class MunicipalOccupancyRetentionDeleteIT {
    private static final Instant NOW = Instant.parse("2026-11-20T10:00:00Z");
    private static final Instant CUTOFF = NOW.minus(Duration.ofDays(7));
    private static final int HISTORY = 400;
    private static final int FACILITIES = 30;
    private static final int BATCH = 100;
    private static final int STOPPED = 300;

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_occ_retention_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @Autowired MunicipalOccupancySnapshotRepositoryAdapter snapshots;
    @Autowired JdbcClient jdbc;
    @Autowired PlatformTransactionManager transactionManager;
    @Autowired DataSource dataSource;

    @DynamicPropertySource
    static void properties(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("parkio.lifecycle.municipal-occupancy-retention.statement-timeout", () -> "PT2S");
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

    /**
     * The bad case for a probe that filters one of facility and source: each facility has a fresh İZUM
     * history and an İSPARK history that stopped long ago, so the newest İSPARK snapshot of a facility
     * lies behind every İZUM snapshot of the facility and behind the newer İSPARK snapshots of the
     * others. Only İSPARK has snapshots older than the cutoff; ANPARK holds one old snapshot per facility,
     * which is its newest and is kept.
     */
    @Test
    void aBatchReadsAboutAsManySnapshotsAsItDeletes() {
        seedSeveralSources();
        long rows = count();
        String plan = explainBatchOf(MunicipalSourceIdentity.ISPARK);

        Measured<Integer> batch = measure(() -> snapshots.deleteExpiredExcludingLatest(CUTOFF, BATCH));

        assertThat(batch.value()).isEqualTo(BATCH);
        assertThat(count()).isEqualTo(rows - BATCH);
        // Each deleted row: one entry of the source index and one of the composite index for the newest
        // snapshot of its facility and source; each kept old row the batch passes (ANPARK's, one per
        // facility) the same. A ranking of the table, or a probe that filters the facility or the source,
        // reads far more.
        assertThat(batch.snapshotRowsRead())
                .as("snapshot rows read to delete %d of %d", BATCH, rows)
                .isLessThanOrEqualTo(4L * BATCH + 3L * FACILITIES);
        System.out.println("snapshot rows read by one batch: " + batch.snapshotRowsRead());
        assertThat(plan).contains(
                "using idx_municipal_occupancy_snapshots_source_facility_fetched on municipal_occupancy_snapshots n");
    }

    /**
     * The old rows a run keeps (here the single snapshot of each of {@link #STOPPED} facilities whose İSPARK
     * feed stopped long ago, older than every deletable row) are read by the first batch of the run only:
     * the next batch starts where the first one stopped.
     */
    @Test
    void aLaterBatchOfARunDoesNotReadTheKeptRowsAgain() {
        seedSeveralSources();
        for (int i = 1; i <= STOPPED; i++) {
            UUID facility = insertFacility(1000 + i);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.ISPARK, "ispark-stopped-" + i),
                    CUTOFF.minus(Duration.ofDays(90)), 1);
        }
        analyze();

        Measured<RetentionBatch> first = measure(() -> snapshots.deleteExpiredExcludingLatest(CUTOFF, BATCH, null));
        Measured<RetentionBatch> second = measure(
                () -> snapshots.deleteExpiredExcludingLatest(CUTOFF, BATCH, first.value().next()));
        System.out.println("snapshot rows read by the first and second batch: "
                + first.snapshotRowsRead() + ", " + second.snapshotRowsRead());

        assertThat(first.value().deleted()).isEqualTo(BATCH);
        assertThat(second.value().deleted()).isEqualTo(BATCH);
        assertThat(second.snapshotRowsRead())
                .as("rows read by the second batch, with %d kept rows before the first batch's end", STOPPED)
                .isLessThanOrEqualTo(4L * BATCH + 3L * FACILITIES);

        // The rest of the run, batch after batch, leaves nothing eligible and keeps every newest row.
        RetentionBatch batch = second.value();
        while (batch.next() != null) {
            batch = snapshots.deleteExpiredExcludingLatest(CUTOFF, BATCH, batch.next());
        }
        assertThat(snapshots.countExpiredExcludingLatest(CUTOFF)).isZero();
        assertThat(jdbc.sql("""
                SELECT count(*) FROM municipal_occupancy_snapshots o
                JOIN municipal_data_sources s ON s.id = o.source_id WHERE s.source_key = :key
                """).param("key", MunicipalSourceIdentity.ISPARK).query(Long.class).single())
                .as("one İSPARK snapshot per facility")
                .isEqualTo(FACILITIES + STOPPED);
    }

    /**
     * İZUM and İSPARK both hold several batches of old readings. Runs that may take no longer than one batch
     * take turns between the two sources instead of staying with the first one, and a run with time cleans
     * both of them.
     */
    @Test
    void runsThatStopEarlyTakeTurnsBetweenTheSources() {
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i),
                    CUTOFF.minus(Duration.ofDays(1)), 20);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.ISPARK, "ispark-" + i),
                    CUTOFF.minus(Duration.ofDays(2)), 20);
        }
        analyze();
        MunicipalOccupancyRetentionService hurried = retention(Duration.ZERO);
        Map<UUID, Long> stored = countBySource();

        List<UUID> stoppedIn = new ArrayList<>();
        for (int run = 0; run < 4; run++) {
            Result result = hurried.cleanup();
            assertThat(result.finished()).isFalse();
            assertThat(result.deletedRows()).isEqualTo(BATCH);
            UUID source = result.stoppedInSource();
            stored.merge(source, -(long) BATCH, Long::sum);
            assertThat(countBySource()).as("only the source the run stopped in lost rows").isEqualTo(stored);
            stoppedIn.add(source);
        }
        assertThat(stoppedIn.get(0)).isNotEqualTo(stoppedIn.get(1));
        assertThat(stoppedIn.subList(2, 4)).isEqualTo(stoppedIn.subList(0, 2));

        Result finished = retention(Duration.ofMinutes(30)).cleanup();
        assertThat(finished.finished()).isTrue();
        assertThat(snapshots.countExpiredExcludingLatest(CUTOFF)).isZero();
        assertThat(countBySource().values()).as("the newest reading of every car park and source")
                .containsExactly((long) FACILITIES, (long) FACILITIES);
    }

    private MunicipalOccupancyRetentionService retention(Duration maxRun) {
        return new MunicipalOccupancyRetentionService(
                snapshots, Clock.fixed(NOW, ZoneOffset.UTC), Duration.ofDays(7), BATCH, maxRun, false, null, null);
    }

    private Map<UUID, Long> countBySource() {
        Map<UUID, Long> counts = new HashMap<>();
        jdbc.sql("SELECT source_id, count(*) AS stored FROM municipal_occupancy_snapshots GROUP BY source_id")
                .query(row -> {
                    counts.put(row.getObject("source_id", UUID.class), row.getLong("stored"));
                });
        return counts;
    }

    /**
     * Whatever makes a batch slow (a bad plan, a lock), PostgreSQL cancels its statement after the
     * retention's statement timeout: the batch rolls back and the caller learns why.
     */
    @Test
    void aBatchThatRunsPastTheStatementTimeoutIsCancelledAndRolledBack() throws Exception {
        seedSeveralSources();
        long rows = count();
        UUID oldestIspark = jdbc.sql("""
                SELECT o.id FROM municipal_occupancy_snapshots o
                JOIN municipal_data_sources s ON s.id = o.source_id
                WHERE s.source_key = :key ORDER BY o.fetched_at LIMIT 1
                """).param("key", MunicipalSourceIdentity.ISPARK).query(UUID.class).single();

        try (Connection holder = dataSource.getConnection()) {
            holder.setAutoCommit(false);
            try (PreparedStatement lock = holder.prepareStatement(
                    "SELECT id FROM municipal_occupancy_snapshots WHERE id = ? FOR UPDATE")) {
                lock.setObject(1, oldestIspark);
                lock.executeQuery().close();
            }
            assertTimeoutPreemptively(Duration.ofSeconds(20), () ->
                    assertThatThrownBy(() -> snapshots.deleteExpiredExcludingLatest(CUTOFF, BATCH))
                            .isInstanceOf(RetentionStatementTimedOutException.class)
                            .hasMessageContaining("PT2S"));
            holder.rollback();
        }

        assertThat(count()).as("the cancelled batch deleted nothing").isEqualTo(rows);
    }

    /**
     * V47 builds its index with a plain CREATE INDEX, which needs a SHARE lock. Behind an open write it
     * gives up after its lock_timeout (SQLSTATE 55P03) instead of waiting, while every later insert would
     * queue behind it.
     */
    @Test
    void v47GivesUpOnItsLockBehindAnOpenWriteInsteadOfQueueingTheInserts() throws Exception {
        ClassPathResource v47 = new ClassPathResource(
                "db/migration/V47__municipal_occupancy_snapshots_source_facility_index.sql");
        jdbc.sql("DROP INDEX IF EXISTS idx_municipal_occupancy_snapshots_source_facility_fetched").update();
        try (Connection writer = dataSource.getConnection()) {
            writer.setAutoCommit(false);
            try (Statement write = writer.createStatement()) {
                write.execute("LOCK TABLE municipal_occupancy_snapshots IN ROW EXCLUSIVE MODE");
            }
            Throwable failure = assertTimeoutPreemptively(Duration.ofSeconds(20), () -> {
                try (Connection migration = dataSource.getConnection()) {
                    migration.setAutoCommit(false);
                    try {
                        ScriptUtils.executeSqlScript(migration, v47);
                        return null;
                    } catch (RuntimeException failed) {
                        return failed;
                    } finally {
                        migration.rollback();
                    }
                }
            });
            writer.rollback();

            assertThat(sqlStates(failure)).as("SQLSTATEs of the failed V47 run").contains("55P03");
        } finally {
            try (Connection migration = dataSource.getConnection()) {
                ScriptUtils.executeSqlScript(migration, v47);
            }
        }
    }

    private static List<String> sqlStates(Throwable failure) {
        List<String> states = new ArrayList<>();
        for (Throwable node = failure; node != null; node = node.getCause()) {
            if (node instanceof SQLException sql) {
                states.add(sql.getSQLState());
            }
        }
        return states;
    }

    @Test
    void repeatedBatchesKeepOnlyTheNewestSnapshotOfEachFacilityAndSourceAndThoseInsideTheWindow() {
        List<UUID> links = seed();
        long eligible = snapshots.countExpiredExcludingLatest(CUTOFF);
        long recent = jdbc.sql("SELECT count(*) FROM municipal_occupancy_snapshots WHERE fetched_at >= :cutoff")
                .param("cutoff", Timestamp.from(CUTOFF)).query(Long.class).single();

        long deleted = 0;
        for (int batch; (batch = snapshots.deleteExpiredExcludingLatest(CUTOFF, BATCH)) > 0; ) {
            deleted += batch;
        }

        assertThat(deleted).isEqualTo(eligible);
        assertThat(snapshots.countExpiredExcludingLatest(CUTOFF)).isZero();
        // The links whose whole history is older than the cutoff keep their newest snapshot.
        long oldOnlyLinks = links.size() / 3;
        assertThat(count()).isEqualTo(recent + oldOnlyLinks);
        for (UUID link : links) {
            Instant newest = jdbc.sql("SELECT max(fetched_at) FROM municipal_occupancy_snapshots WHERE source_link_id = :link")
                    .param("link", link).query(Timestamp.class).single().toInstant();
            assertThat(newest).isIn(NOW, CUTOFF.minus(Duration.ofDays(3)));
        }
    }

    /**
     * {@link #FACILITIES} facilities with an İZUM link each, {@link #HISTORY} hourly snapshots per link. Two
     * of three links have history up to now; every third stopped ten days ago, so all its snapshots are
     * older than the cutoff.
     */
    private void seedSeveralSources() {
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i), NOW, 150);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.ISPARK, "ispark-" + i),
                    CUTOFF.minus(Duration.ofDays(30)), HISTORY);
            seedHistory(insertLink(facility, MunicipalSourceIdentity.ANPARK, "anpark-" + i),
                    CUTOFF.minus(Duration.ofDays(60)), 1);
        }
        analyze();
    }

    private List<UUID> seed() {
        List<UUID> links = new ArrayList<>();
        for (int i = 1; i <= FACILITIES; i++) {
            UUID facility = insertFacility(i);
            UUID izum = insertLink(facility, MunicipalSourceIdentity.IZUM, "izum-" + i);
            seedHistory(izum, i % 3 == 0 ? CUTOFF.minus(Duration.ofDays(3)) : NOW);
            links.add(izum);
        }
        analyze();
        return links;
    }

    private String explainBatchOf(String sourceKey) {
        UUID source = jdbc.sql("SELECT id FROM municipal_data_sources WHERE source_key = :key")
                .param("key", sourceKey).query(UUID.class).single();
        List<String> plan = jdbc.sql("EXPLAIN (ANALYZE, COSTS OFF, TIMING OFF, SUMMARY OFF) "
                        + MunicipalOccupancySnapshotRepositoryAdapter.REPLACED_OF_SOURCE_SQL)
                .param("sourceId", source)
                .param("from", Timestamp.from(MunicipalOccupancySnapshotRepositoryAdapter.FROM_THE_START))
                .param("cutoff", Timestamp.from(CUTOFF))
                .param("batchSize", BATCH)
                .query(String.class).list();
        String text = String.join("\n", plan);
        System.out.println("EXPLAIN, one retention batch of " + BATCH + " for " + sourceKey + " over " + count()
                + " snapshots:\n" + text);
        return text;
    }

    private long count() {
        return jdbc.sql("SELECT count(*) FROM municipal_occupancy_snapshots").query(Long.class).single();
    }

    private record Measured<T>(T value, long snapshotRowsRead) {}

    private <T> Measured<T> measure(Supplier<T> delete) {
        return new TransactionTemplate(transactionManager).execute(status -> {
            long before = snapshotRowsRead();
            T value = delete.get();
            return new Measured<>(value, snapshotRowsRead() - before);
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

    private UUID insertLink(UUID facilityId, String sourceKey, String externalId) {
        UUID id = UUID.randomUUID();
        jdbc.sql("""
                INSERT INTO municipal_facility_source_links(
                  id,facility_id,source_id,external_id,source_name,source_metadata_json,raw_record_hash,
                  first_seen_at,last_seen_at,last_successful_sync_at,active,created_at,updated_at)
                SELECT :id,:facility,id,:external,'facility','{}',:hash,
                  now(),now(),now(),true,now(),now()
                FROM municipal_data_sources WHERE source_key=:sourceKey
                """)
                .param("id", id)
                .param("facility", facilityId)
                .param("external", externalId)
                .param("hash", externalId + "-v1")
                .param("sourceKey", sourceKey)
                .update();
        return id;
    }

    /** {@link #HISTORY} snapshots through the link, one hour apart and ending at {@code newest}. */
    private void seedHistory(UUID linkId, Instant newest) {
        seedHistory(linkId, newest, HISTORY);
    }

    /** {@code history} snapshots through the link, one hour apart and ending at {@code newest}. */
    private void seedHistory(UUID linkId, Instant newest, int history) {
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
                .param("correlation", "seed-" + linkId)
                .param("link", linkId)
                .update();
        jdbc.sql("""
                INSERT INTO municipal_occupancy_snapshots(
                  id, facility_id, source_id, source_link_id, sync_run_id, source_observed_at, fetched_at,
                  timestamp_provenance, capacity_total, occupied_spaces, available_spaces,
                  occupancy_status, raw_record_hash, created_at)
                SELECT gen_random_uuid(), l.facility_id, l.source_id, l.id, :run, NULL,
                       CAST(:newest AS timestamptz) - (:history - g) * interval '1 hour',
                       'FETCH', 1000, g, 0, 'LIVE', 'hash-' || g, now()
                FROM municipal_facility_source_links l
                CROSS JOIN generate_series(1, :history) AS g
                WHERE l.id = :link
                """)
                .param("run", runId)
                .param("newest", Timestamp.from(newest))
                .param("history", history)
                .param("link", linkId)
                .update();
    }
}
