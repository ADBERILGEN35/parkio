package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.infrastructure.lifecycle.ParkingRecordRetentionJob.Settings;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** The record retention jobs on the real schema, foreign keys included. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ParkingRecordRetentionPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-11T00:00:00Z");
    private static final UUID IZUM = UUID.fromString("a1111111-1111-4111-8111-111111111101");
    private static final UUID ISPARK = UUID.fromString("a1111111-1111-4111-8111-111111111104");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    private static JdbcTemplate jdbc;

    private SimpleMeterRegistry meters;

    /** Micrometer holds the source of a gauge weakly: without this, a job may be collected before its gauge is read. */
    private final List<ParkingRecordRetentionJob> jobs = new ArrayList<>();

    @BeforeAll
    static void migrate() {
        Flyway.configure()
                .dataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
        jdbc = new JdbcTemplate(new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword()));
    }

    @BeforeEach
    void clean() {
        meters = new SimpleMeterRegistry();
        jdbc.execute("""
                TRUNCATE outcome_evaluation_triggers, decision_audit, outbox_events,
                    calibration_readiness_assessment, calibration_report, calibration_observation,
                    municipal_osm_import_runs, municipal_source_sync_runs CASCADE
                """);
    }

    @Test
    void aDryRunCountsWhatARealRunWouldDeleteAndDeletesNothing() {
        UUID spot = insertSpot();
        insertTrigger(spot, daysAgo(40), true, false);
        insertTrigger(spot, daysAgo(40), true, true);
        insertTrigger(spot, daysAgo(40), false, false);
        insertTrigger(spot, daysAgo(10), true, false);

        long candidates = job(dryRun(), real()).run("outcome-trigger-retention");

        assertThat(candidates).isEqualTo(1);
        assertThat(count("outcome_evaluation_triggers")).isEqualTo(4);
        assertThat(meters.get("parkio.parking.outcome_trigger_retention.dry_run_candidates").gauge().value())
                .isEqualTo(1.0);
    }

    @Test
    void aRealRunDeletesOneBatchOldestFirstAndTheNextRunGoesOn() {
        UUID spot = insertSpot();
        UUID oldest = insertTrigger(spot, daysAgo(50), true, false);
        UUID older = insertTrigger(spot, daysAgo(45), true, false);
        UUID old = insertTrigger(spot, daysAgo(40), true, false);
        UUID deadLettered = insertTrigger(spot, daysAgo(60), true, true);
        UUID recent = insertTrigger(spot, daysAgo(10), true, false);
        ParkingRecordRetentionJob job = job(real(2), real());

        assertThat(job.run("outcome-trigger-retention")).isEqualTo(2);
        assertThat(ids("outcome_evaluation_triggers")).containsExactlyInAnyOrder(old, deadLettered, recent)
                .doesNotContain(oldest, older);

        assertThat(job.run("outcome-trigger-retention")).isEqualTo(1);
        assertThat(job.run("outcome-trigger-retention")).isZero();
        assertThat(ids("outcome_evaluation_triggers")).containsExactlyInAnyOrder(deadLettered, recent);
        assertThat(meters.get("parkio.parking.outcome_trigger_retention.deleted").functionCounter().count())
                .isEqualTo(3.0);
    }

    @Test
    void syncRunsInUseAndEachSourcesNewestAndNewestSuccessfulRunAreKept() {
        UUID referenced = insertRun(IZUM, daysAgo(41), "SUCCESS");
        insertOsmImport(referenced);
        UUID oldSuccess = insertRun(IZUM, daysAgo(40), "SUCCESS");
        UUID oldFailure = insertRun(IZUM, daysAgo(39), "FAILED");
        UUID newestSuccess = insertRun(IZUM, daysAgo(38), "SUCCESS");
        UUID laterFailure = insertRun(IZUM, daysAgo(37), "FAILED");
        UUID newest = insertRun(IZUM, daysAgo(1), "SKIPPED");
        // A stopped feed: its only run is old, and it stays as the source's newest.
        UUID onlyIspark = insertRun(ISPARK, daysAgo(90), "FAILED");

        assertThat(job(real(), dryRun()).run("municipal-sync-run-retention")).isEqualTo(3);
        assertThat(count("municipal_source_sync_runs")).isEqualTo(7);

        assertThat(job(real(), real()).run("municipal-sync-run-retention")).isEqualTo(3);
        assertThat(ids("municipal_source_sync_runs"))
                .containsExactlyInAnyOrder(referenced, newestSuccess, newest, onlyIspark)
                .doesNotContain(oldSuccess, oldFailure, laterFailure);
    }

    @Test
    void onlyAcknowledgedDeadLettersLeaveTheOutbox() {
        UUID acknowledged = insertOutbox(daysAgo(40), false, true, true);
        UUID open = insertOutbox(daysAgo(40), false, true, false);
        UUID published = insertOutbox(daysAgo(40), true, false, false);
        UUID recentAcknowledged = insertOutbox(daysAgo(5), false, true, true);

        assertThat(job(real(), real()).run("outbox-deadletter-retention")).isEqualTo(1);
        assertThat(ids("outbox_events")).containsExactlyInAnyOrder(open, published, recentAcknowledged)
                .doesNotContain(acknowledged);
    }

    /** A dead letter ages from its acknowledgement: one created long ago but acknowledged lately stays. */
    @Test
    void anAcknowledgedDeadLetterAgesFromItsAcknowledgement() {
        UUID acknowledgedLongAgo = insertOutbox(daysAgo(60), false, true, true, daysAgo(40));
        UUID acknowledgedLately = insertOutbox(daysAgo(60), false, true, true, daysAgo(5));
        UUID flaggedWithoutTime = insertOutbox(daysAgo(40), false, true, true, null);
        UUID recentWithoutTime = insertOutbox(daysAgo(5), false, true, true, null);

        assertThat(job(real(), real()).run("outbox-deadletter-retention")).isEqualTo(2);
        assertThat(ids("outbox_events")).containsExactlyInAnyOrder(acknowledgedLately, recentWithoutTime)
                .doesNotContain(acknowledgedLongAgo, flaggedWithoutTime);
    }

    @Test
    void decisionAuditRowsGoAfterAYearByDefault() {
        UUID spot = insertSpot();
        UUID old = insertAudit(spot, daysAgo(366));
        UUID young = insertAudit(spot, daysAgo(300));
        ParkingRecordRetentionJob job = new ParkingRecordRetentionJob(jdbc, clock(), meters,
                real(), real(), real(), new Settings(true, false, Duration.ofDays(365), 100), real());

        assertThat(job.run("decision-audit-retention")).isEqualTo(1);
        assertThat(ids("decision_audit")).containsExactly(young).doesNotContain(old);
    }

    @Test
    void calibrationAssessmentsGoBeforeTheirReportsInTheSameRun() {
        UUID report = UUID.randomUUID();
        UUID oldReport = insertReport(report, daysAgo(200));
        UUID oldAssessment = insertAssessment(report, daysAgo(200));
        UUID youngReportKey = UUID.randomUUID();
        UUID youngReport = insertReport(youngReportKey, daysAgo(10));
        UUID youngAssessment = insertAssessment(youngReportKey, daysAgo(10));
        UUID oldObservation = insertObservation(daysAgo(200));
        UUID youngObservation = insertObservation(daysAgo(10));
        ParkingRecordRetentionJob job = new ParkingRecordRetentionJob(jdbc, clock(), meters,
                real(), real(), real(), real(), new Settings(true, false, Duration.ofDays(180), 100));

        assertThat(job.run("calibration-retention")).isEqualTo(3);
        assertThat(ids("calibration_readiness_assessment")).containsExactly(youngAssessment)
                .doesNotContain(oldAssessment);
        assertThat(ids("calibration_report")).containsExactly(youngReport).doesNotContain(oldReport);
        assertThat(ids("calibration_observation")).containsExactly(youngObservation)
                .doesNotContain(oldObservation);
    }

    /**
     * An account erasure and the clean-up of erased users delete calibration copies too, in the order of their
     * ledger rows. A run that waited for a copy they hold, while holding one they want, would be a deadlock.
     */
    @Test
    void aRowAnotherTransactionHoldsIsLeftForTheNextRun() {
        UUID held = insertObservation(daysAgo(200));
        insertObservation(daysAgo(190));
        ParkingRecordRetentionJob job = new ParkingRecordRetentionJob(jdbc, clock(), meters,
                real(), real(), real(), real(), new Settings(true, false, Duration.ofDays(180), 100));

        TransactionTemplate other = new TransactionTemplate(new DataSourceTransactionManager(jdbc.getDataSource()));
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            other.executeWithoutResult(status -> {
                jdbc.queryForList("SELECT id FROM calibration_observation WHERE id = ? FOR UPDATE", held);
                try {
                    assertThat(pool.submit(() -> job.run("calibration-retention")).get(15, TimeUnit.SECONDS))
                            .isEqualTo(1);
                } catch (Exception ex) {
                    throw new AssertionError("The retention run waited for the held row", ex);
                }
            });
        } finally {
            pool.shutdownNow();
        }

        assertThat(ids("calibration_observation")).containsExactly(held);
        assertThat(job.run("calibration-retention")).isEqualTo(1);
    }

    @Test
    void aSwitchedOffJobTouchesNothing() {
        UUID spot = insertSpot();
        insertTrigger(spot, daysAgo(40), true, false);
        ParkingRecordRetentionJob job = new ParkingRecordRetentionJob(jdbc, clock(), meters,
                new Settings(false, false, Duration.ofDays(30), 100), real(), real(), real(), real());

        job.cleanup();

        assertThat(count("outcome_evaluation_triggers")).isEqualTo(1);
    }

    private ParkingRecordRetentionJob job(Settings triggers, Settings syncRuns) {
        ParkingRecordRetentionJob job =
                new ParkingRecordRetentionJob(jdbc, clock(), meters, triggers, syncRuns, real(), real(), real());
        jobs.add(job);
        return job;
    }

    private static Settings dryRun() {
        return new Settings(true, true, Duration.ofDays(30), 100);
    }

    private static Settings real() {
        return real(100);
    }

    private static Settings real(int batchSize) {
        return new Settings(true, false, Duration.ofDays(30), batchSize);
    }

    private static Clock clock() {
        return Clock.fixed(NOW, ZoneOffset.UTC);
    }

    private static Timestamp daysAgo(int days) {
        return Timestamp.from(NOW.minus(days, ChronoUnit.DAYS));
    }

    private static long count(String table) {
        Long count = jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
        return count == null ? 0 : count;
    }

    private static List<UUID> ids(String table) {
        return jdbc.queryForList("SELECT id FROM " + table, UUID.class);
    }

    private static UUID insertSpot() {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude,
                    suitable_vehicle_types, parking_context, legal_status, status, expires_at, moderation_deadline_at)
                VALUES (?, ?, ?, 38.42, 27.14, 'CAR', 'STREET', 'LEGAL', 'EXPIRED', now(), now())
                """, id, UUID.randomUUID(), UUID.randomUUID());
        return id;
    }

    private static UUID insertTrigger(UUID spot, Timestamp createdAt, boolean processed, boolean deadLettered) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outcome_evaluation_triggers (id, evaluation_id, parking_spot_id, trigger_type,
                    trigger_reference, evidence_cutoff_at, processed, dead_lettered, created_at)
                VALUES (?, ?, ?, 'VERIFICATION', ?, ?, ?, ?, ?)
                """, id, UUID.randomUUID(), spot, UUID.randomUUID(), createdAt, processed, deadLettered, createdAt);
        return id;
    }

    private static UUID insertRun(UUID source, Timestamp startedAt, String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO municipal_source_sync_runs (id, source_id, correlation_id, started_at, completed_at, status)
                VALUES (?, ?, ?, ?, ?, ?)
                """, id, source, "run-" + id, startedAt, startedAt, status);
        return id;
    }

    private static void insertOsmImport(UUID syncRun) {
        jdbc.update("""
                INSERT INTO municipal_osm_import_runs (id, sync_run_id, input_filename, sha256,
                    import_config_version, clip_version, created_at)
                VALUES (?, ?, 'izmir.osm.pbf', 'abc', 'v1', 'v1', now())
                """, UUID.randomUUID(), syncRun);
    }

    private static UUID insertOutbox(Timestamp createdAt, boolean published, boolean deadLettered,
                                     boolean acknowledged) {
        return insertOutbox(createdAt, published, deadLettered, acknowledged, acknowledged ? createdAt : null);
    }

    private static UUID insertOutbox(Timestamp createdAt, boolean published, boolean deadLettered,
                                     boolean acknowledged, Timestamp acknowledgedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outbox_events (id, aggregate_type, aggregate_id, event_type, payload, occurred_at,
                    published, created_at, dead_lettered, acknowledged_deadletter, acknowledged_at, event_id)
                VALUES (?, 'ParkingSpot', ?, 'ParkingSpotCreated', '{}', ?, ?, ?, ?, ?, ?, ?)
                """, id, UUID.randomUUID(), createdAt, published, createdAt, deadLettered, acknowledged,
                acknowledgedAt, UUID.randomUUID());
        return id;
    }

    private static UUID insertAudit(UUID spot, Timestamp evaluatedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO decision_audit (id, parking_spot_id, evaluation_id, policy_version,
                    decision_engine_version, shadow_mode_version, evaluated_at, disposition, comparison_category,
                    decisive_rule, risk_band, evidence_profile, hard_constraint_family, snapshot_json)
                VALUES (?, ?, ?, 'p1', 'e1', 's1', ?, 'PUBLISH', 'MATCH', 'NONE', 'LOW', 'BASIC', 'NONE', '{}')
                """, id, spot, UUID.randomUUID(), evaluatedAt);
        return id;
    }

    private static UUID insertReport(UUID reportId, Timestamp createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO calibration_report (id, report_id, engine_type, calibration_policy_version, window_start,
                    window_end, cohort_key, observation_count, labeled_count, report_status, source_watermark,
                    generated_at, created_at, report_payload_json)
                VALUES (?, ?, 'DECISION', 'c1', ?, ?, ?, 0, 0, 'READY', ?, ?, ?, '{}')
                """, id, reportId, createdAt, createdAt, "cohort-" + id, createdAt, createdAt, createdAt);
        return id;
    }

    private static UUID insertAssessment(UUID reportId, Timestamp createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO calibration_readiness_assessment (id, assessment_id, engine_type, policy_version,
                    calibration_report_id, readiness_status, assessed_at, created_at, reason_payload_json)
                VALUES (?, ?, 'DECISION', 'p1', ?, 'NOT_READY', ?, ?, '{}')
                """, id, UUID.randomUUID(), reportId, createdAt, createdAt);
        return id;
    }

    private static UUID insertObservation(Timestamp createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO calibration_observation (id, observation_id, engine_type, source_evaluation_id,
                    label_source_id, policy_version, schema_version, mapping_version, aggregation_version,
                    calibration_mapping_version, calibration_policy_version, observation_horizon, cohort_key,
                    attribution_quality, label_quality, label_finality, predicted_at, labeled_at, created_at,
                    observation_payload_json)
                VALUES (?, ?, 'DECISION', ?, ?, 'p1', 's1', 'm1', 'a1', 'cm1', 'c1', 'H24', 'cohort', 'HIGH',
                    'HIGH', 'FINAL', ?, ?, ?, '{}')
                """, id, UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), createdAt, createdAt, createdAt);
        return id;
    }
}
