package com.parkio.parking.infrastructure.persistence.trust;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.FraudShadowRowProcessor;
import com.parkio.parking.application.RewardShadowRowProcessor;
import com.parkio.parking.application.TrustShadowRowProcessor;
import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.application.fraud.FraudShadowFailureStage;
import com.parkio.parking.application.port.ErasedUserShadowRowsPort;
import com.parkio.parking.application.port.FraudShadowObserverPort;
import com.parkio.parking.application.port.RewardShadowObserverPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.port.ValidatedOutcomeForFraudReadPort;
import com.parkio.parking.application.port.ValidatedOutcomeForRewardReadPort;
import com.parkio.parking.application.port.ValidatedOutcomeForTrustReadPort;
import com.parkio.parking.application.reward.RewardShadowFailureStage;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import com.parkio.parking.infrastructure.lifecycle.FraudShadowJob;
import com.parkio.parking.infrastructure.lifecycle.RewardShadowJob;
import com.parkio.parking.infrastructure.lifecycle.TrustShadowJob;
import com.parkio.parking.infrastructure.metrics.FraudShadowSetAsideMetrics;
import com.parkio.parking.infrastructure.metrics.RewardShadowSetAsideMetrics;
import com.parkio.parking.infrastructure.metrics.TrustShadowSetAsideMetrics;
import com.parkio.parking.infrastructure.persistence.FraudShadowAttemptsAdapter;
import com.parkio.parking.infrastructure.persistence.RewardShadowAttemptsAdapter;
import com.parkio.parking.infrastructure.persistence.TrustShadowAttemptsAdapter;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.lang.ref.Reference;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;

/**
 * D-C1 after a rollback: V50 deletes the rows earlier erasures moved to the shared erased-user id once,
 * but an image before this release, run again after V50, writes such rows anew (its erasure moves a later
 * erasure's rows there, and its trust job ledgers the outcomes of the erased owners' spots under that id).
 * V50 does not run a second time, so each run of the trust, reward or fraud shadow job deletes them, whichever
 * runs, before its claim: a roll forward needs no operator step.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class ErasedOwnerShadowRowsSweepPostgresIT {

    private static final UUID SENTINEL = UUID.fromString("00000000-0000-4000-8000-000000000001");
    private static final List<String> ATTEMPT_TABLES = List.of("trust_shadow_outcome_attempts",
            "reward_shadow_outcome_attempts", "fraud_shadow_outcome_attempts");

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_erased_owner_sweep_it")
            .withUsername("parkio")
            .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGIS::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGIS::getUsername);
        registry.add("spring.datasource.password", POSTGIS::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGIS::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.kafka.moderation-consumer.enabled", () -> "false");
        registry.add("parkio.kafka.ai-validation-consumer.enabled", () -> "false");
        registry.add("parkio.lifecycle.parking-expiry.enabled", () -> "false");
        registry.add("parkio.lifecycle.moderation-timeout.enabled", () -> "false");
        registry.add("parkio.lifecycle.outcome-validation.enabled", () -> "false");
        registry.add("parkio.lifecycle.trust-shadow.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private ValidatedOutcomeForTrustReadPort trustOutcomes;

    @Autowired
    private ValidatedOutcomeForRewardReadPort rewardOutcomes;

    @Autowired
    private ValidatedOutcomeForFraudReadPort fraudOutcomes;

    @Autowired
    private TrustShadowRowProcessor trustProcessor;

    @Autowired
    private RewardShadowRowProcessor rewardProcessor;

    @Autowired
    private FraudShadowRowProcessor fraudProcessor;

    @Autowired
    private TrustShadowObserverPort trustObserver;

    @Autowired
    private RewardShadowObserverPort rewardObserver;

    @Autowired
    private FraudShadowObserverPort fraudObserver;

    @Autowired
    private ErasedUserShadowRowsPort erasedUserRows;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    @Autowired
    private AccountErasureHandler erasure;

    @Autowired
    private TrustShadowAttemptsAdapter trustAttempts;

    @Autowired
    private RewardShadowAttemptsAdapter rewardAttempts;

    @Autowired
    private FraudShadowAttemptsAdapter fraudAttempts;

    @BeforeEach
    void cleanDatabase() {
        jdbc.update("DELETE FROM calibration_observation");
        jdbc.update("DELETE FROM trust_snapshot");
        jdbc.update("DELETE FROM trust_ledger");
        jdbc.update("DELETE FROM fraud_evaluation_ledger");
        jdbc.update("DELETE FROM pending_reward_ledger");
        jdbc.update("DELETE FROM outcome_history");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM parking_spots");
    }

    @Test
    void rowsAnOlderImageWroteUnderTheErasedUserAfterV50AreGoneAfterTheNextJobRun() {
        UUID user = UUID.randomUUID();
        // As an image before this release writes them after V50 ran: the shared id's rows and their
        // calibration copies, next to another user's rows that must stay.
        seed(SENTINEL);
        seed(SENTINEL);
        seed(user);
        assertThat(rows(SENTINEL)).containsOnly(Map.entry("trust_snapshot", 1L), Map.entry("trust_ledger", 2L),
                Map.entry("fraud_evaluation_ledger", 2L), Map.entry("pending_reward_ledger", 2L),
                Map.entry("calibration_observation", 4L));

        // One run of the trust job, the one that is on in production: its own transaction, as @Transactional
        // gives the scheduled method.
        new TransactionTemplate(transactionManager).executeWithoutResult(tick -> trustJob().processPendingOutcomes());

        assertThat(rows(SENTINEL).values()).containsOnly(0L);
        assertThat(rows(user)).containsOnly(Map.entry("trust_snapshot", 1L), Map.entry("trust_ledger", 1L),
                Map.entry("fraud_evaluation_ledger", 1L), Map.entry("pending_reward_ledger", 1L),
                Map.entry("calibration_observation", 2L));
        // The spots and outcomes of the shared id stay: the anonymised data the shadow rows came from.
        assertThat(jdbc.queryForObject(
                "SELECT count(*) FROM parking_spots WHERE owner_user_id = ?", Long.class, SENTINEL)).isEqualTo(2L);
    }

    @Test
    void theRewardAndFraudJobsDeleteThemTooWhenTheTrustJobIsOff() {
        seed(SENTINEL);
        TransactionTemplate run = new TransactionTemplate(transactionManager);

        run.executeWithoutResult(tick -> rewardJob().processPendingOutcomes());
        assertThat(rows(SENTINEL).values()).containsOnly(0L);

        seed(SENTINEL);
        run.executeWithoutResult(tick -> fraudJob().processPendingOutcomes());
        assertThat(rows(SENTINEL).values()).containsOnly(0L);
    }

    @Test
    void outcomesSetAsideBeforeTheirOwnersErasureLeaveTheSetAsideGaugesAtTheNextRun() {
        UUID user = UUID.randomUUID();
        UUID outcome = seed(user);
        for (int run = 0; run < TrustShadowAttemptsAdapter.RUNS_BEFORE_SET_ASIDE; run++) {
            trustAttempts.recordFailure(outcome, TrustShadowFailureStage.SNAPSHOT_WRITE_FAILURE);
            rewardAttempts.recordFailure(outcome, RewardShadowFailureStage.LEDGER_APPEND_FAILURE);
            fraudAttempts.recordFailure(outcome, FraudShadowFailureStage.AGGREGATION_FAILURE);
        }
        assertThat(setAsideCounts()).containsExactly(1L, 1L, 1L);
        assertThat(setAsideGauges()).containsExactly(1.0, 1.0, 1.0);

        // The spot moves to the erased-user id and the outcome stays; the claims leave it out from now on,
        // so no run would ever write its ledger row and clear its attempts row.
        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), user, Instant.now()));
        assertThat(jdbc.queryForObject("SELECT count(*) FROM outcome_history WHERE id = ?", Long.class, outcome))
                .isEqualTo(1L);

        new TransactionTemplate(transactionManager).executeWithoutResult(tick -> trustJob().processPendingOutcomes());

        assertThat(setAsideCounts()).containsExactly(0L, 0L, 0L);
        assertThat(setAsideGauges()).containsExactly(0.0, 0.0, 0.0);
    }

    @Test
    void aRunDeletesAtMost500RowsPerTableAndTheNextRunTheRest() {
        UUID spot = spot(SENTINEL);
        jdbc.update("""
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json)
                SELECT gen_random_uuid(), gen_random_uuid(), ?, 'v1', 'v1', 'VERIFICATION', gen_random_uuid(), now(),
                    now(), 'CONFIRMED_CORRECT', 90, 'COMMUNITY_CLAIM_CONFIRMED', false, '{}'
                FROM generate_series(1, 501)
                """, spot);
        jdbc.update("""
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                SELECT gen_random_uuid(), gen_random_uuid(), 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1',
                    'trust-snapshot-v1', 'trust-attribution-v1', o.id, gen_random_uuid(), o.id,
                    'VALIDATED_OUTCOME_REPORTER', 'REPORTER', 'DIRECT', 'ELIGIBLE', 'POSITIVE', 'DEVELOPING', now(),
                    '{}', '{}', '{}'
                FROM outcome_history o WHERE o.parking_spot_id = ?
                """, SENTINEL, spot);
        jdbc.update("""
                INSERT INTO fraud_evaluation_ledger (id, evaluation_id, subject_type, subject_id, fraud_domain, policy_version,
                    schema_version, mapping_version, aggregation_version, source_outcome_record_id, evidence_window_start,
                    evidence_window_end, risk_score, risk_band, confidence_band, effective_evidence_count, disposition,
                    decisive_rule, evaluated_at, evaluation_snapshot_json)
                SELECT gen_random_uuid(), gen_random_uuid(), 'USER', ?, 'CONTRIBUTION_INTEGRITY', 'fraud-policy-v1', 'v1',
                    'v1', 'v1', o.id, now() - interval '1 day', now(), 100, 'LOW', 'HIGH', 1, 'NO_ACTION', 'rule', now(), '{}'
                FROM outcome_history o WHERE o.parking_spot_id = ?
                """, SENTINEL, spot);
        jdbc.update("""
                INSERT INTO pending_reward_ledger (id, evaluation_id, reward_subject_type, reward_subject_id, contribution_role,
                    source_outcome_record_id, source_contribution_id, source_parking_spot_id, evidence_group_id,
                    reward_policy_version, attribution_mapping_version, snapshot_schema_version, disposition, reward_unit,
                    calculated_amount, eligibility, primary_reason, outcome_classification, outcome_confidence_band,
                    evaluated_at, evidence_cutoff_at, contribution_json, evaluation_json)
                SELECT gen_random_uuid(), gen_random_uuid(), 'USER', ?, 'REPORTER', o.id, gen_random_uuid(), o.parking_spot_id,
                    o.parking_spot_id, 'v1', 'v1', 'v1', 'PENDING', 'POINTS', 5, 'ELIGIBLE', 'CONFIRMED',
                    'CONFIRMED_CORRECT', 'HIGH', now(), now(), '{}', '{}'
                FROM outcome_history o WHERE o.parking_spot_id = ?
                """, SENTINEL, spot);
        for (String attempts : ATTEMPT_TABLES) {
            jdbc.update("""
                    INSERT INTO %s (outcome_history_id, attempts, next_attempt_at, last_failure, updated_at)
                    SELECT o.id, 5, now() + interval '1 day', 'LEDGER_APPEND_FAILURE', now()
                    FROM outcome_history o WHERE o.parking_spot_id = ?
                    """.formatted(attempts), spot);
        }
        Function<String, Long> left = table -> jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
        List<String> tables = List.of("trust_ledger", "fraud_evaluation_ledger", "pending_reward_ledger",
                ATTEMPT_TABLES.get(0), ATTEMPT_TABLES.get(1), ATTEMPT_TABLES.get(2));
        assertThat(tables).allSatisfy(table -> assertThat(left.apply(table)).as(table).isEqualTo(501L));

        erasedUserRows.deleteBatch();
        assertThat(tables).allSatisfy(table -> assertThat(left.apply(table)).as(table).isEqualTo(1L));

        erasedUserRows.deleteBatch();
        assertThat(tables).allSatisfy(table -> assertThat(left.apply(table)).as(table).isZero());
    }

    @Test
    void aRowAnotherTransactionHoldsIsSkippedAndTakenAtALaterRun() throws Exception {
        seed(SENTINEL);
        seed(SENTINEL);
        try (Connection other = dataSource.getConnection()) {
            other.setAutoCommit(false);
            try (PreparedStatement lock = other.prepareStatement(
                    "SELECT id FROM trust_ledger WHERE subject_id = ? LIMIT 1 FOR UPDATE")) {
                lock.setObject(1, SENTINEL);
                lock.executeQuery().close();
            }

            erasedUserRows.deleteBatch();

            // The held ledger row and its calibration copy stay; everything else went, without waiting.
            assertThat(rows(SENTINEL)).containsOnly(Map.entry("trust_snapshot", 0L), Map.entry("trust_ledger", 1L),
                    Map.entry("fraud_evaluation_ledger", 0L), Map.entry("pending_reward_ledger", 0L),
                    Map.entry("calibration_observation", 1L));
            other.rollback();
        }

        erasedUserRows.deleteBatch();
        assertThat(rows(SENTINEL).values()).containsOnly(0L);
    }

    /** The attempts rows have their own delete: a run that records a failure holds one while the sweep runs. */
    @Test
    void anAttemptsRowAnotherTransactionHoldsIsSkippedAndTakenAtALaterRun() throws Exception {
        for (String table : ATTEMPT_TABLES) {
            jdbc.update("DELETE FROM pending_reward_ledger");
            UUID held = seed(SENTINEL);
            UUID free = seed(SENTINEL);
            for (UUID outcome : List.of(held, free)) {
                jdbc.update("""
                        INSERT INTO %s (outcome_history_id, attempts, next_attempt_at, last_failure, updated_at)
                        VALUES (?, 5, now() + interval '1 day', 'LEDGER_APPEND_FAILURE', now())
                        """.formatted(table), outcome);
            }
            try (Connection other = dataSource.getConnection()) {
                other.setAutoCommit(false);
                try (PreparedStatement lock = other.prepareStatement(
                        "SELECT 1 FROM " + table + " WHERE outcome_history_id = ? FOR UPDATE")) {
                    lock.setObject(1, held);
                    lock.executeQuery().close();
                }

                erasedUserRows.deleteBatch();

                // A wait for the held row would end in the lock timeout and roll the whole run back.
                assertThat(jdbc.queryForList("SELECT outcome_history_id FROM " + table, UUID.class)).as(table)
                        .containsExactly(held);
                assertThat(rows(SENTINEL).values()).as(table).containsOnly(0L);
                other.rollback();
            }

            erasedUserRows.deleteBatch();
            assertThat(jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class)).as(table).isZero();
        }
    }

    private List<Long> setAsideCounts() {
        return List.of(trustAttempts.countSetAside(), rewardAttempts.countSetAside(), fraudAttempts.countSetAside());
    }

    /** Each gauge as a first scrape reads it (a new instance, so nothing cached). */
    private List<Double> setAsideGauges() {
        Clock clock = Clock.systemUTC();
        return List.of(
                gauge(registry -> new TrustShadowSetAsideMetrics(registry, trustAttempts, clock)),
                gauge(registry -> new RewardShadowSetAsideMetrics(registry, rewardAttempts, clock)),
                gauge(registry -> new FraudShadowSetAsideMetrics(registry, fraudAttempts, clock)));
    }

    private static double gauge(Function<MeterRegistry, Object> metrics) {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        Object source = metrics.apply(registry); // Micrometer holds it weakly
        assertThat(registry.getMeters()).hasSize(1);
        double value = registry.getMeters().get(0).measure().iterator().next().getValue();
        Reference.reachabilityFence(source);
        return value;
    }

    private TrustShadowJob trustJob() {
        return new TrustShadowJob(trustOutcomes, trustProcessor, trustObserver, erasedUserRows, 10);
    }

    private RewardShadowJob rewardJob() {
        return new RewardShadowJob(rewardOutcomes, rewardProcessor, rewardObserver, erasedUserRows, 10);
    }

    private FraudShadowJob fraudJob() {
        return new FraudShadowJob(fraudOutcomes, fraudProcessor, fraudObserver, erasedUserRows, 10);
    }

    private UUID spot(UUID owner) {
        UUID spot = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                VALUES (?, ?, ?, 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'CAR', 'STREET', 'LEGAL', 'ACTIVE', now() + interval '1 day')
                """, spot, owner, UUID.randomUUID());
        return spot;
    }

    /** One spot and outcome of the subject, a row in each shadow table, and two calibration copies. */
    private UUID seed(UUID subject) {
        UUID spot = spot(subject);
        UUID outcome = UUID.randomUUID();
        UUID trustEvaluation = UUID.randomUUID();
        UUID fraudEvaluation = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json)
                VALUES (?, ?, ?, 'v1', 'v1', 'VERIFICATION', ?, now(), now(), 'CONFIRMED_CORRECT', 90,
                    'COMMUNITY_CLAIM_CONFIRMED', false, '{}')
                """, outcome, UUID.randomUUID(), spot, UUID.randomUUID());
        jdbc.update("""
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                VALUES (?, ?, 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1', 'trust-snapshot-v1',
                    'trust-attribution-v1', ?, ?, ?, 'VALIDATED_OUTCOME_REPORTER', 'REPORTER', 'DIRECT', 'ELIGIBLE',
                    'POSITIVE', 'DEVELOPING', now(), '{}', '{}', '{}')
                """, UUID.randomUUID(), trustEvaluation, subject, outcome, UUID.randomUUID(), outcome);
        jdbc.update("""
                INSERT INTO trust_snapshot (id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, last_evaluated_at, snapshot_json)
                VALUES (?, 'REPORTER', ?, 'PARKING_REPORT_ACCURACY', 'trust-policy-v1', 'trust-snapshot-v1', now(), '{}')
                ON CONFLICT DO NOTHING
                """, UUID.randomUUID(), subject);
        jdbc.update("""
                INSERT INTO fraud_evaluation_ledger (id, evaluation_id, subject_type, subject_id, fraud_domain, policy_version,
                    schema_version, mapping_version, aggregation_version, source_outcome_record_id, evidence_window_start,
                    evidence_window_end, risk_score, risk_band, confidence_band, effective_evidence_count, disposition,
                    decisive_rule, evaluated_at, evaluation_snapshot_json)
                VALUES (?, ?, 'USER', ?, 'CONTRIBUTION_INTEGRITY', 'fraud-policy-v1', 'v1', 'v1', 'v1', ?,
                    now() - interval '1 day', now(), 100, 'LOW', 'HIGH', 1, 'NO_ACTION', 'rule', now(), '{}')
                """, UUID.randomUUID(), fraudEvaluation, subject, outcome);
        jdbc.update("""
                INSERT INTO pending_reward_ledger (id, evaluation_id, reward_subject_type, reward_subject_id, contribution_role,
                    source_outcome_record_id, source_contribution_id, source_parking_spot_id, evidence_group_id,
                    reward_policy_version, attribution_mapping_version, snapshot_schema_version, disposition, reward_unit,
                    calculated_amount, eligibility, primary_reason, outcome_classification, outcome_confidence_band,
                    evaluated_at, evidence_cutoff_at, contribution_json, evaluation_json)
                VALUES (?, ?, 'USER', ?, 'REPORTER', ?, ?, ?, ?, 'v1', 'v1', 'v1', 'PENDING', 'POINTS', 5, 'ELIGIBLE',
                    'CONFIRMED', 'CONFIRMED_CORRECT', 'HIGH', now(), now(), '{}', '{}')
                """, UUID.randomUUID(), UUID.randomUUID(), subject, outcome, UUID.randomUUID(), spot, spot);
        calibrationCopy("TRUST", trustEvaluation, outcome);
        calibrationCopy("FRAUD", fraudEvaluation, outcome);
        return outcome;
    }

    private void calibrationCopy(String engine, UUID evaluation, UUID outcome) {
        jdbc.update("""
                INSERT INTO calibration_observation (id, observation_id, engine_type, source_evaluation_id,
                    label_source_id, policy_version, schema_version, mapping_version, aggregation_version,
                    calibration_mapping_version, calibration_policy_version, observation_horizon, cohort_key,
                    attribution_quality, label_quality, label_finality, predicted_at, labeled_at,
                    observation_payload_json)
                VALUES (?, ?, ?, ?, ?, 'v1', 'v1', 'v1', 'v1', 'v1', 'v1', 'SHORT_TERM', 'cohort', 'DIRECT',
                    'HIGH', 'FINAL', now(), now(), '{}')
                """, UUID.randomUUID(), UUID.randomUUID(), engine, evaluation, outcome);
    }

    private Map<String, Long> rows(UUID subject) {
        Map<String, Long> rows = new LinkedHashMap<>();
        rows.put("trust_snapshot", count("SELECT count(*) FROM trust_snapshot WHERE subject_id = ?", subject));
        rows.put("trust_ledger", count("SELECT count(*) FROM trust_ledger WHERE subject_id = ?", subject));
        rows.put("fraud_evaluation_ledger",
                count("SELECT count(*) FROM fraud_evaluation_ledger WHERE subject_id = ?", subject));
        rows.put("pending_reward_ledger",
                count("SELECT count(*) FROM pending_reward_ledger WHERE reward_subject_id = ?", subject));
        rows.put("calibration_observation", count("""
                SELECT count(*) FROM calibration_observation c
                JOIN parking_spots s ON s.owner_user_id = ?
                JOIN outcome_history o ON o.parking_spot_id = s.id AND o.id = c.label_source_id
                """, subject));
        return rows;
    }

    private long count(String sql, UUID subject) {
        Long count = jdbc.queryForObject(sql, Long.class, subject);
        return count == null ? 0 : count;
    }
}
