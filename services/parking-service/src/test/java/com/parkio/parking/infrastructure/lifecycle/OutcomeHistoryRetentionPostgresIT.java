package com.parkio.parking.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.infrastructure.lifecycle.ParkingRecordRetentionJob.Settings;
import com.parkio.parking.infrastructure.persistence.OutcomeHistoryPeriod;
import com.parkio.parking.infrastructure.persistence.ParkingOwnerFenceAdapter;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/** The outcome retention on the real schema: a spot's outcomes go whole, with every row made from them. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class OutcomeHistoryRetentionPostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-22T00:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final List<String> TABLES = List.of("outcome_history", "trust_ledger", "fraud_evaluation_ledger",
            "pending_reward_ledger", "calibration_observation", "trust_shadow_outcome_attempts",
            "trust_calibration_attempts", "trust_snapshot", "parking_spots");

    @Container
    static final PostgreSQLContainer<?> POSTGRES = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName());

    private static JdbcTemplate jdbc;
    private static DataSourceTransactionManager transactionManager;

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
        transactionManager = new DataSourceTransactionManager(jdbc.getDataSource());
    }

    @BeforeEach
    void clean() {
        meters = new SimpleMeterRegistry();
        jdbc.execute("TRUNCATE parking_spots, trust_snapshot, calibration_observation, erased_user_tombstones CASCADE");
    }

    @Test
    void aDryRunCountsTheRowsARealRunDeletesAndDeletesNothing() {
        UUID due = endedSpot("FILLED");
        outcomeWithShadowRows(due, daysAgo(400));
        outcomeWithShadowRows(due, daysAgo(399));
        outcomeWithShadowRows(endedSpot("EXPIRED"), daysAgo(10));
        Map<String, Long> before = counts();

        // Per outcome: itself, its trust and fraud rows; the spot's one reward row. The copies are not counted.
        assertThat(job(true, 100).run("outcome-history-retention")).isEqualTo(7);
        assertThat(counts()).isEqualTo(before);
        assertThat(meters.get("parkio.parking.outcome_history_retention.dry_run_candidates").gauge().value())
                .isEqualTo(7.0);

        assertThat(job(false, 100).run("outcome-history-retention")).isEqualTo(7);
        assertThat(job(true, 100).run("outcome-history-retention")).isZero();
    }

    @Test
    void anEndedSpotsOutcomesGoWithEveryRowMadeFromThemAndTheRestStays() {
        UUID due = endedSpot("FILLED");
        outcomeWithShadowRows(due, daysAgo(400));
        UUID young = endedSpot("EXPIRED");
        UUID youngOutcome = outcomeWithShadowRows(young, daysAgo(10));

        assertThat(job(false, 100).run("outcome-history-retention")).isEqualTo(4);

        // The spots stay, and the trust the reporters earned.
        assertThat(counts()).containsExactlyInAnyOrderEntriesOf(Map.of("outcome_history", 1L, "trust_ledger", 1L,
                "fraud_evaluation_ledger", 1L, "pending_reward_ledger", 1L, "calibration_observation", 2L,
                "trust_shadow_outcome_attempts", 1L, "trust_calibration_attempts", 1L, "trust_snapshot", 2L,
                "parking_spots", 2L));
        assertThat(jdbc.queryForObject("SELECT id FROM outcome_history", UUID.class)).isEqualTo(youngOutcome);
        assertThat(jdbc.queryForList("SELECT DISTINCT label_source_id FROM calibration_observation", UUID.class))
                .containsExactly(youngOutcome);
    }

    /** With only the old outcome gone, the reward claim would find the spot without its reward row. */
    @Test
    void aSpotIsKeptWholeWhileOneOfItsOutcomesIsInsideThePeriod() {
        UUID spot = endedSpot("REJECTED");
        outcomeWithShadowRows(spot, daysAgo(400));
        outcome(spot, daysAgo(364));

        assertThat(job(false, 100).run("outcome-history-retention")).isZero();
        assertThat(count("outcome_history")).isEqualTo(2);
        assertThat(count("pending_reward_ledger")).isEqualTo(1);
    }

    @ParameterizedTest
    @ValueSource(strings = {"PENDING_VALIDATION", "PENDING_REVIEW", "ACTIVE", "VERIFIED", "SUSPICIOUS"})
    void aSpotThatHasNotEndedIsLeftAlone(String status) {
        outcomeWithShadowRows(endedSpot(status), daysAgo(400));

        assertThat(job(true, 100).run("outcome-history-retention")).isZero();
        assertThat(job(false, 100).run("outcome-history-retention")).isZero();
        assertThat(count("outcome_history")).isEqualTo(1);
    }

    @Test
    void aSpotWithATriggerStillWaitingIsLeftAloneAndADeadLetterDoesNotKeepIt() {
        UUID waiting = endedSpot("EXPIRED");
        outcome(waiting, daysAgo(400));
        trigger(waiting, false, false);
        UUID handled = endedSpot("EXPIRED");
        outcome(handled, daysAgo(400));
        trigger(handled, true, false);
        trigger(handled, false, true);

        assertThat(job(false, 100).run("outcome-history-retention")).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT parking_spot_id FROM outcome_history", UUID.class))
                .containsExactly(waiting);
    }

    @Test
    void aRunTakesTheOldestSpotsUpToTheBatchAndTheNextRunGoesOn() {
        UUID newest = endedSpot("EXPIRED");
        outcome(newest, daysAgo(370));
        UUID oldest = endedSpot("EXPIRED");
        outcome(oldest, daysAgo(400));
        outcome(oldest, daysAgo(366));
        UUID middle = endedSpot("EXPIRED");
        outcome(middle, daysAgo(390));
        ParkingRecordRetentionJob job = job(false, 2);

        assertThat(job.run("outcome-history-retention")).isEqualTo(3);
        assertThat(jdbc.queryForList("SELECT parking_spot_id FROM outcome_history", UUID.class))
                .containsExactly(newest);
        assertThat(job.run("outcome-history-retention")).isEqualTo(1);
        assertThat(job.run("outcome-history-retention")).isZero();
        assertThat(meters.get("parkio.parking.outcome_history_retention.deleted").functionCounter().count())
                .isEqualTo(4.0);
    }

    /** A shadow job holds the outcomes it claimed while it writes their ledger rows; erasure holds the spot. */
    @ParameterizedTest
    @ValueSource(strings = {
            "SELECT id FROM outcome_history WHERE id = ? FOR NO KEY UPDATE",
            "SELECT ps.id FROM parking_spots ps JOIN outcome_history oh ON oh.parking_spot_id = ps.id "
                    + "WHERE oh.id = ? FOR UPDATE OF ps"})
    void aSpotAnotherTransactionHoldsIsLeftWholeForTheNextRun(String hold) {
        UUID held = endedSpot("EXPIRED");
        UUID heldOutcome = outcomeWithShadowRows(held, daysAgo(400));
        outcome(held, daysAgo(399));
        outcome(endedSpot("EXPIRED"), daysAgo(398));
        ParkingRecordRetentionJob job = job(false, 100);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            new TransactionTemplate(transactionManager).executeWithoutResult(status -> {
                jdbc.queryForList(hold, heldOutcome);
                try {
                    assertThat(pool.submit(() -> job.run("outcome-history-retention")).get(15, TimeUnit.SECONDS))
                            .isEqualTo(1);
                } catch (Exception ex) {
                    throw new AssertionError("The retention run waited for the held spot", ex);
                }
            });
        } finally {
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForList("SELECT DISTINCT parking_spot_id FROM outcome_history", UUID.class))
                .containsExactly(held);
        assertThat(count("trust_ledger")).isEqualTo(1);
        assertThat(job.run("outcome-history-retention")).isEqualTo(5);
    }

    /** The erasure of an account deletes its shadow rows itself; between its tombstone and that, nothing is touched. */
    @Test
    void theSpotOfAnOwnerBeingErasedIsLeftToTheErasure() {
        UUID spot = endedSpot("EXPIRED");
        outcomeWithShadowRows(spot, daysAgo(400));
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) "
                + "SELECT owner_user_id, now() FROM parking_spots WHERE id = ?", spot);

        assertThat(job(false, 100).run("outcome-history-retention")).isZero();
        assertThat(count("trust_ledger")).isEqualTo(1);
    }

    /** One spot whose delete fails must not keep the others of the run, nor lose part of its own rows. */
    @Test
    void aSpotThatFailsIsRolledBackAloneAndTheOthersGo() {
        UUID failing = endedSpot("EXPIRED");
        UUID failingOutcome = outcomeWithShadowRows(failing, daysAgo(400));
        outcomeWithShadowRows(endedSpot("EXPIRED"), daysAgo(390));
        jdbc.execute("""
                CREATE FUNCTION refuse_outcome_delete() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN
                    IF OLD.id = '%s' THEN
                        RAISE EXCEPTION 'refused by the test';
                    END IF;
                    RETURN OLD;
                END $$""".formatted(failingOutcome));
        jdbc.execute("CREATE TRIGGER refuse_outcome_delete BEFORE DELETE ON outcome_history "
                + "FOR EACH ROW EXECUTE FUNCTION refuse_outcome_delete()");
        try {
            assertThat(job(false, 100).run("outcome-history-retention")).isEqualTo(4);
        } finally {
            jdbc.execute("DROP TRIGGER refuse_outcome_delete ON outcome_history");
            jdbc.execute("DROP FUNCTION refuse_outcome_delete()");
        }

        assertThat(counts()).containsEntry("outcome_history", 1L).containsEntry("trust_ledger", 1L)
                .containsEntry("fraud_evaluation_ledger", 1L).containsEntry("pending_reward_ledger", 1L)
                .containsEntry("calibration_observation", 2L);
    }

    /** The reward and fraud claims and the retention read outcomes by evaluation time (V57). */
    @Test
    void outcomesOfAPeriodAreFoundThroughAnIndex() {
        List<String> plan = new TransactionTemplate(transactionManager).execute(status -> {
            jdbc.execute("SET LOCAL enable_seqscan = off");
            return jdbc.queryForList("EXPLAIN SELECT id FROM outcome_history WHERE evaluated_at < now() "
                    + "ORDER BY evaluated_at, id LIMIT 10", String.class);
        });

        assertThat(String.join("\n", plan)).contains("idx_outcome_history_evaluated").doesNotContain("Sort");
    }

    private ParkingRecordRetentionJob job(boolean dryRun, int batchSize) {
        Settings off = new Settings(false, true, Duration.ofDays(30), 100);
        OutcomeHistoryRetention outcomes = new OutcomeHistoryRetention(jdbc, new ParkingOwnerFenceAdapter(jdbc),
                transactionManager, new OutcomeHistoryPeriod(Duration.ofDays(365), CLOCK), true, dryRun, batchSize);
        meters = new SimpleMeterRegistry();
        ParkingRecordRetentionJob job =
                new ParkingRecordRetentionJob(jdbc, CLOCK, meters, off, off, off, off, off, List.of(outcomes));
        jobs.add(job);
        return job;
    }

    private static Timestamp daysAgo(int days) {
        return Timestamp.from(NOW.minus(days, ChronoUnit.DAYS));
    }

    private static long count(String table) {
        Long count = jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
        return count == null ? 0 : count;
    }

    private static Map<String, Long> counts() {
        Map<String, Long> counts = new LinkedHashMap<>();
        TABLES.forEach(table -> counts.put(table, count(table)));
        return counts;
    }

    private static UUID endedSpot(String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude,
                    suitable_vehicle_types, parking_context, legal_status, status, expires_at, moderation_deadline_at)
                VALUES (?, ?, ?, 38.42, 27.14, 'CAR', 'STREET', 'LEGAL', ?, now(), now())
                """, id, UUID.randomUUID(), UUID.randomUUID(), status);
        return id;
    }

    private static void trigger(UUID spot, boolean processed, boolean deadLettered) {
        jdbc.update("""
                INSERT INTO outcome_evaluation_triggers (id, evaluation_id, parking_spot_id, trigger_type,
                    trigger_reference, evidence_cutoff_at, processed, dead_lettered)
                VALUES (gen_random_uuid(), gen_random_uuid(), ?, 'EXPIRATION', gen_random_uuid(), now(), ?, ?)
                """, spot, processed, deadLettered);
    }

    private static UUID outcome(UUID spot, Timestamp evaluatedAt) {
        UUID outcome = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json)
                VALUES (?, gen_random_uuid(), ?, 'v1', 'v1', 'CLAIM', gen_random_uuid(), ?, ?, 'CONFIRMED_CORRECT', 90,
                    'COMMUNITY_CLAIM_CONFIRMED', false, '{}')
                """, outcome, spot, evaluatedAt, evaluatedAt);
        return outcome;
    }

    /** With a trust, a fraud and (for the spot's first outcome) a reward row, their copies and counts. */
    private static UUID outcomeWithShadowRows(UUID spot, Timestamp evaluatedAt) {
        UUID outcome = outcome(spot, evaluatedAt);
        UUID subject = jdbc.queryForObject("SELECT owner_user_id FROM parking_spots WHERE id = ?", UUID.class, spot);
        UUID trustEvaluation = UUID.randomUUID();
        UUID fraudEvaluation = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                VALUES (gen_random_uuid(), ?, 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1',
                    'trust-snapshot-v1', 'trust-attribution-v1', ?, gen_random_uuid(), ?, 'VALIDATED_OUTCOME_REPORTER',
                    'REPORTER', 'DIRECT', 'ELIGIBLE', 'POSITIVE', 'DEVELOPING', ?, '{}', '{}', '{}')
                """, trustEvaluation, subject, outcome, outcome, evaluatedAt);
        jdbc.update("""
                INSERT INTO trust_snapshot (id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, last_evaluated_at, snapshot_json)
                VALUES (gen_random_uuid(), 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1',
                    'trust-snapshot-v1', ?, '{}')
                ON CONFLICT DO NOTHING
                """, subject, evaluatedAt);
        jdbc.update("""
                INSERT INTO fraud_evaluation_ledger (id, evaluation_id, subject_type, subject_id, fraud_domain, policy_version,
                    schema_version, mapping_version, aggregation_version, source_outcome_record_id, evidence_window_start,
                    evidence_window_end, risk_score, risk_band, confidence_band, effective_evidence_count, disposition,
                    decisive_rule, evaluated_at, evaluation_snapshot_json)
                VALUES (gen_random_uuid(), ?, 'USER', ?, 'CONTRIBUTION_INTEGRITY', 'fraud-policy-v1', 'v1', 'v1', 'v1', ?,
                    ?, ?, 100, 'LOW', 'HIGH', 1, 'OBSERVE', 'rule', ?, '{}')
                """, fraudEvaluation, subject, outcome, evaluatedAt, evaluatedAt, evaluatedAt);
        if (count("pending_reward_ledger WHERE source_parking_spot_id = '" + spot + "'") == 0) {
            jdbc.update("""
                    INSERT INTO pending_reward_ledger (id, evaluation_id, reward_subject_type, reward_subject_id,
                        contribution_role, source_outcome_record_id, source_contribution_id, source_parking_spot_id,
                        evidence_group_id, reward_policy_version, attribution_mapping_version, snapshot_schema_version,
                        disposition, reward_unit, calculated_amount, eligibility, primary_reason, outcome_classification,
                        outcome_confidence_band, evaluated_at, evidence_cutoff_at, contribution_json, evaluation_json)
                    VALUES (gen_random_uuid(), gen_random_uuid(), 'USER', ?, 'REPORTER', ?, gen_random_uuid(), ?, ?,
                        'reward-policy-v1', 'v1', 'v1', 'PENDING', 'POINTS', 5, 'ELIGIBLE', 'CONFIRMED',
                        'CONFIRMED_CORRECT', 'HIGH', ?, ?, '{}', '{}')
                    """, subject, outcome, spot, spot, evaluatedAt, evaluatedAt);
        }
        jdbc.update("""
                INSERT INTO trust_shadow_outcome_attempts (outcome_history_id, attempts, next_attempt_at, last_failure,
                    updated_at) VALUES (?, 1, now(), 'LEDGER_APPEND_FAILURE', now())
                """, outcome);
        jdbc.update("""
                INSERT INTO trust_calibration_attempts (evaluation_id, attempts, next_attempt_at, last_failure, updated_at)
                VALUES (?, 1, now(), 'OBSERVATION_FAILURE', now())
                """, trustEvaluation);
        calibrationCopy("TRUST", trustEvaluation, outcome);
        calibrationCopy("FRAUD", fraudEvaluation, outcome);
        return outcome;
    }

    private static void calibrationCopy(String engine, UUID evaluation, UUID outcome) {
        jdbc.update("""
                INSERT INTO calibration_observation (id, observation_id, engine_type, source_evaluation_id,
                    label_source_id, policy_version, schema_version, mapping_version, aggregation_version,
                    calibration_mapping_version, calibration_policy_version, observation_horizon, cohort_key,
                    attribution_quality, label_quality, label_finality, predicted_at, labeled_at,
                    observation_payload_json)
                VALUES (gen_random_uuid(), gen_random_uuid(), ?, ?, ?, 'v1', 'v1', 'v1', 'v1', 'v1', 'v1', 'SHORT_TERM',
                    'cohort', 'DIRECT', 'HIGH', 'FINAL', now(), now(), '{}')
                """, engine, evaluation, outcome);
    }
}
