package com.parkio.parking.infrastructure.persistence.calibration;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.ContinuousCalibrationApplicationService;
import com.parkio.parking.application.ContinuousCalibrationRowProcessor;
import com.parkio.parking.application.calibration.CalibrationCandidate;
import com.parkio.parking.application.calibration.CalibrationProcessingResult;
import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.calibration.CalibrationEngineType;
import com.parkio.parking.infrastructure.lifecycle.ParkingRecordRetentionJob;
import com.parkio.parking.testsupport.PostgisTestImages;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.List;
import java.util.UUID;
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

/** The calibration job against PostgreSQL: what one row may cost the others, and what a report covers. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class CalibrationPersistencePostgresIT {

    private static final int MAX_ATTEMPTS = 3;
    private static final String READABLE_SNAPSHOT = "{\"level\":\"ESTABLISHED\"}";
    private static final String UNREADABLE_SNAPSHOT = "not json";

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(PostgisTestImages.dockerImageName())
            .withDatabaseName("parkio_calibration_persistence_it")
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
    private ContinuousCalibrationRowProcessor processor;

    @Autowired
    private ContinuousCalibrationApplicationService service;

    @Autowired
    private AccountErasureHandler erasure;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    private final Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);

    @BeforeEach
    void cleanDatabase() {
        // CASCADE: an erasure also leaves status history and outcome triggers of the spots it ended.
        jdbc.execute("TRUNCATE calibration_readiness_assessment, calibration_report, calibration_observation, "
                + "trust_ledger, fraud_evaluation_ledger, outcome_history, parking_spots, erased_user_tombstones CASCADE");
    }

    /** A caught unique violation aborts the PostgreSQL transaction, and everything written with it is lost. */
    @Test
    void anObservationThatExistsAlreadyDoesNotLoseTheOthersOfItsTransaction() {
        trustRow(UUID.randomUUID(), now.minusSeconds(120), READABLE_SNAPSHOT);
        trustRow(UUID.randomUUID(), now.minusSeconds(60), READABLE_SNAPSHOT);
        List<? extends CalibrationCandidate> batch = service.findCandidates(CalibrationEngineType.TRUST, 10);
        assertThat(batch).hasSize(2);
        assertThat(service.observe(batch.get(0))).isTrue();

        List<Boolean> appended = new TransactionTemplate(transactionManager).execute(status ->
                batch.stream().map(service::observe).toList());

        assertThat(appended).containsExactly(false, true);
        assertThat(count("calibration_observation")).isEqualTo(2);
    }

    /** An evaluation is observed once, by the table's key; a new calibration version does not bring it back. */
    @Test
    void rowsObservedUnderAnEarlierCalibrationVersionAreNotReadAgain() {
        trustRow(UUID.randomUUID(), now.minusSeconds(120), READABLE_SNAPSHOT);
        fraudRow(UUID.randomUUID(), now.minusSeconds(120), "LOW");
        processor.processBatch(CalibrationEngineType.TRUST, 10);
        processor.processBatch(CalibrationEngineType.FRAUD, 10);
        assertThat(count("calibration_observation")).isEqualTo(2);

        jdbc.update("""
                UPDATE calibration_observation SET calibration_mapping_version = 'calibration-mapping-v0',
                    calibration_policy_version = 'calibration-policy-v0', observation_horizon = 'AT_EVALUATION'
                """);

        assertThat(service.findCandidates(CalibrationEngineType.TRUST, 10)).isEmpty();
        assertThat(service.findCandidates(CalibrationEngineType.FRAUD, 10)).isEmpty();
    }

    /** A batch of one: the older row takes the only place until its failed runs are used up. */
    @Test
    void aTrustRowThatCannotBeReadIsSetAsideAndTriedAgainLater() {
        UUID poison = trustRow(UUID.randomUUID(), now.minusSeconds(120), UNREADABLE_SNAPSHOT);
        UUID valid = trustRow(UUID.randomUUID(), now.minusSeconds(60), READABLE_SNAPSHOT);

        assertTheRowBehindIsReached(CalibrationEngineType.TRUST, "trust_calibration_attempts", poison, valid);

        jdbc.update("UPDATE trust_ledger SET previous_snapshot_json = ? WHERE evaluation_id = ?",
                READABLE_SNAPSHOT, poison);
        jdbc.update("UPDATE trust_calibration_attempts SET next_attempt_at = now() - INTERVAL '1 second'");
        processor.processBatch(CalibrationEngineType.TRUST, 1);
        assertThat(count("calibration_observation")).isEqualTo(2);
        assertThat(count("trust_calibration_attempts")).isZero();
    }

    /** After an image rollback the ledger can hold a value the running image does not know. */
    @Test
    void aFraudRowWithAnUnknownValueIsSetAside() {
        UUID poison = fraudRow(UUID.randomUUID(), now.minusSeconds(120), "ADDED_BY_A_NEWER_BUILD");
        UUID valid = fraudRow(UUID.randomUUID(), now.minusSeconds(60), "LOW");

        assertTheRowBehindIsReached(CalibrationEngineType.FRAUD, "fraud_calibration_attempts", poison, valid);
    }

    private void assertTheRowBehindIsReached(CalibrationEngineType engine, String attempts, UUID poison, UUID valid) {
        for (int run = 0; run < MAX_ATTEMPTS; run++) {
            assertThat(processor.processBatch(engine, 1).failedCount()).as("run " + run).isEqualTo(1);
        }
        assertThat(processor.processBatch(engine, 1).appendedCount()).isEqualTo(1);
        assertThat(jdbc.queryForList("SELECT source_evaluation_id FROM calibration_observation", UUID.class))
                .containsExactly(valid);
        assertThat(jdbc.queryForObject("SELECT attempts FROM " + attempts + " WHERE evaluation_id = ?",
                Integer.class, poison)).isEqualTo(MAX_ATTEMPTS);
        assertThat(processor.processBatch(engine, 1).candidateCount()).isZero();
    }

    /** D-C1: the erasure deletes copies through the ledger rows, so a copy made after it would stay for good. */
    @Test
    void nothingIsCopiedForAUserWhoseErasureHasBegun() {
        UUID erased = UUID.randomUUID();
        trustRow(erased, now.minusSeconds(120), READABLE_SNAPSHOT);
        fraudRow(erased, now.minusSeconds(120), "LOW");
        // As in the erasure's transaction: the tombstone is there, the batch was read before the ledger rows went.
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, now())", erased);

        CalibrationProcessingResult trust = processor.processBatch(CalibrationEngineType.TRUST, 10);
        CalibrationProcessingResult fraud = processor.processBatch(CalibrationEngineType.FRAUD, 10);

        assertThat(trust.candidateCount()).isEqualTo(1);
        assertThat(fraud.candidateCount()).isEqualTo(1);
        assertThat(count("calibration_observation")).isZero();
    }

    /** The attempts rows are keyed by ids derived from the user's id. */
    @Test
    void anErasureTakesTheAttemptsRowsOfTheUserWithIt() {
        UUID erased = UUID.randomUUID();
        UUID bystander = UUID.randomUUID();
        trustRow(erased, now.minusSeconds(120), UNREADABLE_SNAPSHOT);
        fraudRow(erased, now.minusSeconds(120), "ADDED_BY_A_NEWER_BUILD");
        UUID kept = trustRow(bystander, now.minusSeconds(60), UNREADABLE_SNAPSHOT);
        processor.processBatch(CalibrationEngineType.TRUST, 10);
        processor.processBatch(CalibrationEngineType.FRAUD, 10);
        assertThat(count("trust_calibration_attempts")).isEqualTo(2);
        assertThat(count("fraud_calibration_attempts")).isEqualTo(1);

        erasure.handle(new UserErasureRequestedEvent(UUID.randomUUID(), UUID.randomUUID(), erased, Instant.now()));

        assertThat(jdbc.queryForList("SELECT evaluation_id FROM trust_calibration_attempts", UUID.class))
                .containsExactly(kept);
        assertThat(count("fraud_calibration_attempts")).isZero();
    }

    /**
     * The retention job deletes copies by the time they were stored, which is never before the evaluation. An
     * evaluation inside the period can only have a copy inside it, so nothing deleted is made again.
     */
    @Test
    void aCopyTheRetentionJobDeletedIsNotMadeAgain() {
        trustRow(UUID.randomUUID(), now.minus(Duration.ofDays(181)), READABLE_SNAPSHOT);
        UUID recent = trustRow(UUID.randomUUID(), now.minus(Duration.ofDays(179)), READABLE_SNAPSHOT);
        for (UUID evaluation : jdbc.queryForList("SELECT evaluation_id FROM trust_ledger", UUID.class)) {
            observation("TRUST|trust-policy-v1|*|*|MEDIUM_TERM", evaluation,
                    jdbc.queryForObject("SELECT evaluated_at FROM trust_ledger WHERE evaluation_id = ?",
                            Timestamp.class, evaluation).toInstant());
        }

        assertThat(calibrationRetention().run("calibration-retention")).isEqualTo(1);

        assertThat(jdbc.queryForList("SELECT source_evaluation_id FROM calibration_observation", UUID.class))
                .containsExactly(recent);
        assertThat(service.findCandidates(CalibrationEngineType.TRUST, 10)).isEmpty();
    }

    /** A set-aside evaluation is tried once a day, so one untouched for the whole period is no longer read. */
    @Test
    void failedRunsNobodyRepeatsGoWithTheRetention() {
        trustRow(UUID.randomUUID(), now.minusSeconds(120), UNREADABLE_SNAPSHOT);
        fraudRow(UUID.randomUUID(), now.minusSeconds(120), "ADDED_BY_A_NEWER_BUILD");
        processor.processBatch(CalibrationEngineType.TRUST, 10);
        processor.processBatch(CalibrationEngineType.FRAUD, 10);
        assertThat(calibrationRetention().run("calibration-retention")).isZero();

        jdbc.update("UPDATE trust_calibration_attempts SET updated_at = now() - INTERVAL '181 days'");
        jdbc.update("UPDATE fraud_calibration_attempts SET updated_at = now() - INTERVAL '181 days'");

        assertThat(calibrationRetention().run("calibration-retention")).isEqualTo(2);
        assertThat(count("trust_calibration_attempts") + count("fraud_calibration_attempts")).isZero();
        assertThat(count("trust_ledger") + count("fraud_evaluation_ledger")).isEqualTo(2);
    }

    /** More rows than two pages, several batches: the day's report counts them all, once. */
    @Test
    void aReportCoversItsWholeDayAndIsMadeOnce() {
        Instant day = now.truncatedTo(ChronoUnit.DAYS).minus(Duration.ofDays(3));
        Instant stored = day.plus(Duration.ofDays(1));
        String cohort = "TRUST|trust-policy-v1|*|*|MEDIUM_TERM";
        jdbc.update("""
                INSERT INTO calibration_observation (id, observation_id, engine_type, source_evaluation_id,
                    label_source_id, policy_version, schema_version, mapping_version, aggregation_version,
                    calibration_mapping_version, calibration_policy_version, observation_horizon, cohort_key,
                    attribution_quality, label_quality, label_finality, predicted_at, labeled_at, created_at,
                    observation_payload_json)
                SELECT gen_random_uuid(), gen_random_uuid(), 'TRUST', gen_random_uuid(), gen_random_uuid(),
                    'trust-policy-v1', 'v1', 'v1', 'v1', 'v1', 'v1', 'MEDIUM_TERM', ?, 'DIRECT', 'DIRECT', 'FINAL',
                    -- Ten rows share each instant, so page borders fall between rows of one instant.
                    ?::timestamptz + (n / 10) * INTERVAL '1 second', ?::timestamptz, ?::timestamptz, ?
                FROM generate_series(0, 1199) AS n
                """, cohort, Timestamp.from(day), Timestamp.from(day), Timestamp.from(stored), payload());
        // Neither belongs to the day: its end is excluded, and the other cohort has its own report.
        observation(cohort, UUID.randomUUID(), day.plus(Duration.ofDays(1)));
        observation("TRUST|trust-policy-v2|*|*|MEDIUM_TERM", UUID.randomUUID(), day);

        assertThat(processor.processBatch(CalibrationEngineType.TRUST, 10).reportId()).isPresent();

        assertThat(jdbc.queryForMap("""
                SELECT observation_count, labeled_count, report_status, cohort_key, window_start, window_end
                FROM calibration_report"""))
                .containsEntry("observation_count", 1200)
                .containsEntry("labeled_count", 1200)
                .containsEntry("report_status", "GENERATED")
                .containsEntry("cohort_key", cohort)
                .containsEntry("window_start", Timestamp.from(day))
                .containsEntry("window_end", Timestamp.from(day.plus(Duration.ofDays(1))));
        for (int run = 0; run < 5; run++) {
            processor.processBatch(CalibrationEngineType.TRUST, 10);
        }
        assertThat(jdbc.queryForList("SELECT cohort_key || ' ' || observation_count FROM calibration_report "
                + "ORDER BY window_start, cohort_key", String.class))
                .containsExactly(cohort + " 1200", "TRUST|trust-policy-v2|*|*|MEDIUM_TERM 1", cohort + " 1");
        assertThat(count("calibration_readiness_assessment")).isEqualTo(3);
    }

    @Test
    void aDayIsReportedOnlyWhenItIsOverAndItsCopiesHaveSettled() {
        Instant today = now.truncatedTo(ChronoUnit.DAYS);
        String cohort = "TRUST|trust-policy-v1|*|*|MEDIUM_TERM";
        observation(cohort, UUID.randomUUID(), today);
        observation(cohort, UUID.randomUUID(), today.minus(Duration.ofDays(5)));
        UUID late = observation(cohort, UUID.randomUUID(), today.minus(Duration.ofDays(5)));
        jdbc.update("UPDATE calibration_observation SET created_at = now() WHERE observation_id = ?", late);

        assertThat(processor.processBatch(CalibrationEngineType.TRUST, 10).reportId()).isEmpty();

        jdbc.update("UPDATE calibration_observation SET created_at = now() - INTERVAL '25 hours' WHERE observation_id = ?",
                late);
        assertThat(processor.processBatch(CalibrationEngineType.TRUST, 10).reportId()).isPresent();
        assertThat(processor.processBatch(CalibrationEngineType.TRUST, 10).reportId()).isEmpty();
        assertThat(count("calibration_report")).isEqualTo(1);
    }

    /** The window after a poisoned one is reported, and the poisoned one says that it failed. */
    @Test
    void aStoredObservationThatCannotBeReadDoesNotBlockTheLaterWindows() {
        Instant today = now.truncatedTo(ChronoUnit.DAYS);
        String cohort = "TRUST|trust-policy-v1|*|*|MEDIUM_TERM";
        UUID poison = observation(cohort, UUID.randomUUID(), today.minus(Duration.ofDays(6)));
        jdbc.update("UPDATE calibration_observation SET label_finality = 'ADDED_BY_A_NEWER_BUILD', "
                + "attribution_quality = 'ADDED_BY_A_NEWER_BUILD' WHERE observation_id = ?", poison);
        observation(cohort, UUID.randomUUID(), today.minus(Duration.ofDays(5)));

        processor.processBatch(CalibrationEngineType.TRUST, 10);
        processor.processBatch(CalibrationEngineType.TRUST, 10);

        assertThat(jdbc.queryForList("SELECT report_status FROM calibration_report ORDER BY window_start", String.class))
                .containsExactly("FAILED", "INSUFFICIENT_DATA");
    }

    /** After an image rollback the oldest day can belong to a cohort the running image cannot name. */
    @Test
    void aCohortKeyThisVersionDoesNotKnowIsLeftAloneAndDoesNotBlockTheOthers() {
        Instant today = now.truncatedTo(ChronoUnit.DAYS);
        String cohort = "TRUST|trust-policy-v1|*|*|MEDIUM_TERM";
        observation("TRUST|trust-policy-v1|*|*|ADDED_BY_A_NEWER_BUILD", UUID.randomUUID(), today.minus(Duration.ofDays(9)));
        observation("TRUST|trust-policy-v1|*|ADDED_LABEL|MEDIUM_TERM", UUID.randomUUID(), today.minus(Duration.ofDays(8)));
        observation(cohort + "|ADDED_PART", UUID.randomUUID(), today.minus(Duration.ofDays(7)));
        observation("TRUST|trust-policy-v1|HIGH|POSITIVE|MEDIUM_TERM", UUID.randomUUID(), today.minus(Duration.ofDays(6)));
        observation(cohort, UUID.randomUUID(), today.minus(Duration.ofDays(5)));

        for (int run = 0; run < 3; run++) {
            processor.processBatch(CalibrationEngineType.TRUST, 10);
        }

        assertThat(jdbc.queryForList("SELECT cohort_key FROM calibration_report ORDER BY window_start", String.class))
                .containsExactly("TRUST|trust-policy-v1|HIGH|POSITIVE|MEDIUM_TERM", cohort);
    }

    private ParkingRecordRetentionJob calibrationRetention() {
        var off = new ParkingRecordRetentionJob.Settings(false, true, Duration.ofDays(365), 100);
        return new ParkingRecordRetentionJob(jdbc, Clock.systemUTC(), new SimpleMeterRegistry(), off, off, off, off,
                new ParkingRecordRetentionJob.Settings(true, false, Duration.ofDays(180), 100));
    }

    private long count(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM " + table, Long.class);
    }

    private static String payload() {
        return """
                {"prediction":{"engineType":"TRUST","policyVersion":"trust-policy-v1","schemaVersion":"v1",
                 "mappingVersion":"v1","aggregationVersion":"v1","predictedBand":"ESTABLISHED",
                 "predictedCategory":"POSITIVE","sourceEvaluationId":"00000000-0000-0000-0000-000000000001"},
                 "label":{"labelCategory":"POSITIVE","labelSource":"OUTCOME_HISTORY","labelQuality":"DIRECT",
                 "labelFinality":"FINAL","sourceRecordId":"00000000-0000-0000-0000-000000000002",
                 "labeledAt":"2026-07-28T10:00:00Z"},"observationCompletenessBasisPoints":10000}
                """;
    }

    /** Stored at the instant of its evaluation. */
    private UUID observation(String cohort, UUID evaluationId, Instant predictedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO calibration_observation (id, observation_id, engine_type, source_evaluation_id,
                    label_source_id, policy_version, schema_version, mapping_version, aggregation_version,
                    calibration_mapping_version, calibration_policy_version, observation_horizon, cohort_key,
                    attribution_quality, label_quality, label_finality, predicted_at, labeled_at, created_at,
                    observation_payload_json)
                VALUES (?, ?, 'TRUST', ?, COALESCE((SELECT source_outcome_record_id FROM trust_ledger
                                                    WHERE evaluation_id = ?), gen_random_uuid()),
                    'v1', 'v1', 'v1', 'v1', 'v1', 'v1', 'MEDIUM_TERM', ?, 'DIRECT', 'DIRECT', 'FINAL', ?, ?, ?, ?)
                """, id, id, evaluationId, evaluationId, cohort, Timestamp.from(predictedAt),
                Timestamp.from(predictedAt), Timestamp.from(predictedAt), payload());
        return id;
    }

    /** @return the evaluation id */
    private UUID trustRow(UUID subject, Instant evaluatedAt, String previousSnapshot) {
        UUID evaluation = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO trust_ledger (id, evaluation_id, subject_type, subject_id, trust_domain, trust_policy_version,
                    snapshot_schema_version, attribution_mapping_version, source_outcome_record_id, source_evidence_id,
                    source_evidence_group_id, evidence_type, contribution_role, attribution_quality, eligibility,
                    update_direction, trust_level, evaluated_at, evidence_json, previous_snapshot_json, evaluation_json)
                VALUES (?, ?, 'REPORTER', ?, 'SPOT_REPORTING', 'trust-policy-v1', 'v1', 'v1', ?, ?, ?, 'OUTCOME',
                    'REPORTER', 'DIRECT', 'ELIGIBLE', 'UP', 'HIGH_CONFIDENCE', ?, '{}', ?, '{}')
                """, UUID.randomUUID(), evaluation, subject, outcome(subject, evaluatedAt), UUID.randomUUID(),
                UUID.randomUUID(), Timestamp.from(evaluatedAt), previousSnapshot);
        return evaluation;
    }

    /** @return the evaluation id */
    private UUID fraudRow(UUID subject, Instant evaluatedAt, String riskBand) {
        UUID evaluation = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO fraud_evaluation_ledger (id, evaluation_id, subject_type, subject_id, fraud_domain, policy_version,
                    schema_version, mapping_version, aggregation_version, source_outcome_record_id, evidence_window_start,
                    evidence_window_end, risk_score, risk_band, confidence_band, effective_evidence_count, disposition,
                    decisive_rule, evaluated_at, evaluation_snapshot_json)
                VALUES (?, ?, 'USER', ?, 'SPOT_REPORTING', 'fraud-policy-v1', 'v1', 'v1', 'v1', ?, ?, ?, 100, ?, 'HIGH', 1,
                    'OBSERVE', 'rule', ?, '{}')
                """, UUID.randomUUID(), evaluation, subject, outcome(subject, evaluatedAt),
                Timestamp.from(evaluatedAt.minus(Duration.ofDays(7))), Timestamp.from(evaluatedAt), riskBand,
                Timestamp.from(evaluatedAt));
        return evaluation;
    }

    private UUID outcome(UUID owner, Instant evaluatedAt) {
        UUID spot = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO parking_spots (id, owner_user_id, media_id, latitude, longitude, location,
                    suitable_vehicle_types, parking_context, legal_status, status, moderation_deadline_at)
                VALUES (?, ?, ?, 41.0, 29.0, ST_SetSRID(ST_MakePoint(29.0, 41.0), 4326)::geography,
                    'CAR', 'STREET', 'LEGAL', 'ACTIVE', now() + interval '1 day')
                """, spot, owner, UUID.randomUUID());
        UUID outcome = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outcome_history (id, evaluation_id, parking_spot_id, policy_version, snapshot_schema_version,
                    trigger_type, trigger_reference, evaluated_at, evidence_cutoff_at, classification, confidence,
                    primary_reason, validation_window_open, snapshot_json)
                VALUES (?, ?, ?, 'v1', 'v1', 'CLAIM', ?, ?, ?, 'CONFIRMED_CORRECT', 90,
                    'COMMUNITY_CLAIM_CONFIRMED', false, '{}')
                """, outcome, UUID.randomUUID(), spot, UUID.randomUUID(), Timestamp.from(evaluatedAt),
                Timestamp.from(evaluatedAt));
        return outcome;
    }
}
