package com.parkio.parking.infrastructure.persistence.fraud;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.FraudShadowApplicationService;
import com.parkio.parking.application.FraudShadowRowProcessor;
import com.parkio.parking.application.fraud.FraudReporterOutcomeAggregate;
import com.parkio.parking.application.fraud.FraudShadowProcessingResult;
import com.parkio.parking.application.fraud.ValidatedOutcomeForFraud;
import com.parkio.parking.application.port.FraudLedgerPort;
import com.parkio.parking.application.port.FraudReporterOutcomeAggregateReadPort;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.ValidatedOutcomeForFraudReadPort;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.fraud.FraudAggregationVersion;
import com.parkio.parking.fraud.FraudDisposition;
import com.parkio.parking.fraud.FraudLedgerEntry;
import com.parkio.parking.fraud.FraudReplayComparison;
import com.parkio.parking.fraud.FraudReplayer;
import com.parkio.parking.fraud.FraudSubject;
import com.parkio.parking.fraud.FraudSubjectType;
import com.parkio.parking.infrastructure.persistence.FraudLedgerRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.jpa.FraudLedgerJpaRepository;
import com.parkio.parking.outcome.OutcomeClassification;
import com.parkio.parking.outcome.OutcomeEvaluation;
import com.parkio.parking.outcome.OutcomeReason;
import com.parkio.parking.outcome.OutcomeSnapshot;
import com.parkio.parking.outcome.confidence.OutcomeConfidence;
import com.parkio.parking.outcome.evaluation.OutcomeEvaluationContext;
import com.parkio.parking.outcome.evidence.OutcomeEvidence;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import com.parkio.parking.outcome.history.OutcomeHistoryRecord;
import com.parkio.parking.outcome.policy.OutcomePolicyVersion;
import com.parkio.parking.outcome.port.OutcomeHistoryPort;
import com.parkio.parking.outcome.timeline.OutcomeTimeline;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import com.parkio.parking.testsupport.PostgisTestImages;
import org.testcontainers.utility.DockerImageName;

@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class FraudShadowPersistencePostgresIT {

    private static final DockerImageName POSTGIS_IMAGE = PostgisTestImages.dockerImageName();

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(POSTGIS_IMAGE)
            .withDatabaseName("parkio_fraud_persistence_it")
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
        registry.add("parkio.lifecycle.reward-shadow.enabled", () -> "false");
        registry.add("parkio.lifecycle.fraud-shadow.enabled", () -> "false");
        registry.add("parkio.lifecycle.calibration.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private ParkingSpotRepository spots;

    @Autowired
    private OutcomeHistoryPort outcomeHistory;

    @Autowired
    private FraudShadowRowProcessor processor;

    @Autowired
    private FraudLedgerPort ledger;

    @Autowired
    private FraudLedgerJpaRepository jpa;

    @Autowired
    private ValidatedOutcomeForFraudReadPort outcomes;

    @Autowired
    private FraudReporterOutcomeAggregateReadPort aggregates;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private FraudShadowApplicationService fraudService;

    /** Outcomes whose ledger append fails in this test, like a bug or a broken row would. */
    private static final Set<UUID> FAILING_OUTCOMES = ConcurrentHashMap.newKeySet();

    private static final int FAILED_RUNS_BEFORE_SET_ASIDE = 5;

    @BeforeEach
    void cleanDatabase() {
        FAILING_OUTCOMES.clear();
        jdbc.update("DELETE FROM fraud_evaluation_ledger");
        jdbc.update("DELETE FROM outcome_history");
        jdbc.update("DELETE FROM parking_spots");
    }

    /**
     * PKDB-12: an outcome whose run fails writes nothing, so it stayed at the head of the claim and
     * a batch of such outcomes stalled the job for good. After a few failed runs in a row it is set
     * aside for a day, and the outcomes behind it go through.
     */
    @Test
    void outcomeWhoseRunsKeepFailingIsSetAsideAndTheOnesBehindItGoThrough() {
        ValidatedOutcomeForFraud failing = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 95,
                Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForFraud behind = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 95,
                Instant.parse("2026-07-28T09:05:00Z"));
        FAILING_OUTCOMES.add(failing.outcomeRecord().recordId());

        // A batch of one: the older, failing outcome takes the only place.
        for (int run = 0; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            assertThat(runOnce(1)).containsExactly(FraudShadowProcessingResult.Status.FAILED);
        }
        assertThat(runOnce(1)).containsExactly(FraudShadowProcessingResult.Status.APPENDED);
        assertThat(jpa.count()).isEqualTo(1);
        assertThat(latest(behind).sourceOutcomeRecordId()).isEqualTo(behind.outcomeRecord().recordId());

        // A day later it gets one run again; once it goes through, its failed runs are forgotten.
        FAILING_OUTCOMES.clear();
        jdbc.update("UPDATE fraud_shadow_outcome_attempts SET next_attempt_at = now() - INTERVAL '1 second'");
        assertThat(runOnce(1)).containsExactly(FraudShadowProcessingResult.Status.APPENDED);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM fraud_shadow_outcome_attempts", Long.class)).isZero();
    }

    /** PKDB-12: a row this build cannot read must not fail the rows claimed with it, nor keep its place. */
    @Test
    void outcomeThisBuildCannotReadIsSetAsideWithoutFailingTheOthers() {
        ValidatedOutcomeForFraud unreadable = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 95,
                Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForFraud readable = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 95,
                Instant.parse("2026-07-28T09:05:00Z"));
        jdbc.update("UPDATE outcome_history SET trigger_type = 'ADDED_BY_A_NEWER_BUILD' WHERE id = ?",
                unreadable.outcomeRecord().recordId());

        assertThat(claim(10)).extracting(candidate -> candidate.outcomeRecord().recordId())
                .containsExactly(readable.outcomeRecord().recordId());
        for (int run = 1; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            assertThat(claim(1)).isEmpty();
        }
        assertThat(claim(1)).extracting(candidate -> candidate.outcomeRecord().recordId())
                .containsExactly(readable.outcomeRecord().recordId());
    }

    /** PKDB-12: a duplicate evaluation is reported as one and leaves the row's transaction usable. */
    @Test
    void duplicateEvaluationLeavesTheTransactionUsable() {
        ValidatedOutcomeForFraud candidate = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 95,
                Instant.parse("2026-07-28T10:00:00Z"));
        assertThat(processor.process(candidate).status()).isEqualTo(FraudShadowProcessingResult.Status.APPENDED);

        Long rows = new TransactionTemplate(transactionManager).execute(row -> {
            assertThat(fraudService.process(candidate).status())
                    .isEqualTo(FraudShadowProcessingResult.Status.DUPLICATE);
            return jdbc.queryForObject("SELECT count(*) FROM fraud_evaluation_ledger", Long.class);
        });
        assertThat(rows).isEqualTo(1);
    }

    private List<FraudShadowProcessingResult.Status> runOnce(int limit) {
        return new TransactionTemplate(transactionManager).execute(tick ->
                outcomes.claimPendingReporterFraudCandidates(limit).stream()
                        .map(candidate -> processor.process(candidate).status())
                        .toList());
    }

    private List<ValidatedOutcomeForFraud> claim(int limit) {
        return new TransactionTemplate(transactionManager)
                .execute(tick -> outcomes.claimPendingReporterFraudCandidates(limit));
    }

    @TestConfiguration
    static class FailingLedgerConfig {

        @Bean
        @Primary
        FraudLedgerPort failingFraudLedger(FraudLedgerRepositoryAdapter adapter) {
            return new FraudLedgerPort() {
                @Override
                public void append(FraudLedgerEntry entry) {
                    if (FAILING_OUTCOMES.contains(entry.sourceOutcomeRecordId())) {
                        throw new IllegalStateException("test: append fails");
                    }
                    adapter.append(entry);
                }

                @Override
                public Optional<FraudLedgerEntry> findByEvaluationId(UUID evaluationId) {
                    return adapter.findByEvaluationId(evaluationId);
                }

                @Override
                public List<FraudLedgerEntry> findBySubject(FraudSubject subject) {
                    return adapter.findBySubject(subject);
                }
            };
        }
    }

    @Test
    void firstEligibleOutcomeCommitsOneFraudEvaluation() {
        ValidatedOutcomeForFraud candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        FraudShadowProcessingResult result = processor.process(candidate);

        assertThat(result.status()).isEqualTo(FraudShadowProcessingResult.Status.APPENDED);
        assertThat(jpa.count()).isEqualTo(1);
        assertThat(latest(candidate).riskScoreBasisPoints()).isGreaterThanOrEqualTo(0);
    }

    /**
     * FraudShadowJob claims its batch in one transaction and appends each row in a new one, so the
     * claim must not block the ledger's foreign key checks or the spots' own updates.
     */
    @Test
    void claimedOutcomeIsAppendedWhileTheClaimTransactionIsOpen() {
        candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            FraudShadowProcessingResult.Status status = transactions.execute(claim -> {
                List<ValidatedOutcomeForFraud> batch = outcomes.claimPendingReporterFraudCandidates(10);
                assertThat(batch).hasSize(1);
                try {
                    // A second instance skips the claimed row.
                    assertThat(pool.submit(() -> transactions.execute(
                                    other -> outcomes.claimPendingReporterFraudCandidates(10)))
                            .get(15, TimeUnit.SECONDS)).isEmpty();
                    FraudShadowProcessingResult result =
                            pool.submit(() -> processor.process(batch.get(0))).get(15, TimeUnit.SECONDS);
                    assertThat(pool.submit(() -> jdbc.queryForList(
                                    "SELECT id FROM parking_spots FOR UPDATE NOWAIT", UUID.class))
                            .get(15, TimeUnit.SECONDS)).hasSize(1);
                    return result.status();
                } catch (Exception ex) {
                    // Leaving the claim transaction releases the lock the other thread waits for.
                    throw new AssertionError("Blocked by the open claim transaction", ex);
                }
            });

            assertThat(status).isEqualTo(FraudShadowProcessingResult.Status.APPENDED);
            assertThat(jpa.count()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void duplicateOutcomeDeliveryDoesNotCreateSecondEvaluation() {
        ValidatedOutcomeForFraud candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        processor.process(candidate);
        FraudShadowProcessingResult duplicate = processor.process(candidate);

        assertThat(duplicate.status()).isEqualTo(FraudShadowProcessingResult.Status.DUPLICATE);
        assertThat(jpa.count()).isEqualTo(1);
    }

    @Test
    void sameEvidenceProcessedConcurrentlyProducesOneLogicalEvaluation() throws Exception {
        ValidatedOutcomeForFraud candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<FraudShadowProcessingResult> first = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(candidate);
            });
            Future<FraudShadowProcessingResult> second = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(candidate);
            });
            start.countDown();

            List<FraudShadowProcessingResult.Status> statuses =
                    List.of(first.get(30, TimeUnit.SECONDS).status(), second.get(30, TimeUnit.SECONDS).status());
            assertThat(statuses).contains(FraudShadowProcessingResult.Status.APPENDED);
            assertThat(statuses).contains(FraudShadowProcessingResult.Status.DUPLICATE);
            assertThat(jpa.count()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void distinctOutcomesForSameReporterPreserveBothEvaluations() throws Exception {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForFraud first = candidate(
                reporter,
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForFraud second = candidate(
                reporter,
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.MODERATOR_REJECTION,
                95,
                Instant.parse("2026-07-28T10:05:00Z"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<FraudShadowProcessingResult> left = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(first);
            });
            Future<FraudShadowProcessingResult> right = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(second);
            });
            start.countDown();

            assertThat(left.get(30, TimeUnit.SECONDS).status()).isEqualTo(FraudShadowProcessingResult.Status.APPENDED);
            assertThat(right.get(30, TimeUnit.SECONDS).status()).isEqualTo(FraudShadowProcessingResult.Status.APPENDED);
            assertThat(ledger.findBySubject(subject(reporter))).hasSize(2);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void replayMatchesStoredEvaluation() {
        ValidatedOutcomeForFraud candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        processor.process(candidate);
        FraudLedgerEntry entry = latest(candidate);

        FraudReplayComparison replay = new FraudReplayer().replay(entry);

        assertThat(replay.identical()).isTrue();
    }

    @Test
    void replayDoesNotMutateDatabase() {
        ValidatedOutcomeForFraud candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        processor.process(candidate);
        FraudLedgerEntry entry = latest(candidate);
        long countBefore = jpa.count();

        FraudReplayComparison replay = new FraudReplayer().replay(entry);

        assertThat(replay.identical()).isTrue();
        assertThat(jpa.count()).isEqualTo(countBefore);
    }

    /**
     * D-C3 (PKTRUST-05), the audit's case: an honest reporter shares three spots; each is taken by a
     * driver who does not tap claim and one passer-by reports it FILLED. Each spot leaves its
     * publication row, the FILLED verification row and the expiry row. Counted per row, that was
     * six "likely incorrect" outcomes and ELEVATED_RISK. Per spot, by its latest outcome, a lone
     * FILLED report is neutral and a publication is no evidence.
     */
    @Test
    void threeSpotsEachWithOneFilledReportAreNotElevatedRisk() {
        UUID reporter = fixedReporter();
        Instant start = Instant.parse("2026-07-28T08:00:00Z");
        OutcomeHistoryRecord last = null;
        for (int spot = 0; spot < 3; spot++) {
            UUID spotId = UUID.randomUUID();
            Instant publishedAt = start.plus(Duration.ofHours(spot));
            saveSpot(spotId, reporter, publishedAt.minus(Duration.ofMinutes(5)));
            append(spotId, OutcomeClassification.UNKNOWN, OutcomeReason.VALIDATION_WINDOW_OPEN, 40, publishedAt);
            append(spotId, OutcomeClassification.LIKELY_INCORRECT, OutcomeReason.COMMUNITY_FILLED_REPORTS, 65,
                    publishedAt.plus(Duration.ofMinutes(10)));
            last = append(spotId, OutcomeClassification.LIKELY_INCORRECT, OutcomeReason.COMMUNITY_FILLED_REPORTS, 65,
                    publishedAt.plus(Duration.ofMinutes(30)));
        }
        ValidatedOutcomeForFraud candidate = new ValidatedOutcomeForFraud(last, reporter);

        assertThat(processor.process(candidate).status()).isEqualTo(FraudShadowProcessingResult.Status.APPENDED);

        FraudLedgerEntry entry = latest(candidate);
        assertThat(entry.disposition()).isNotEqualTo(FraudDisposition.ELEVATED_RISK);
        assertThat(entry.aggregationVersion()).isEqualTo(FraudAggregationVersion.V2);
        assertThat(entry.snapshot().featureVector().likelyIncorrectCount()).isZero();
        assertThat(entry.snapshot().featureVector().eligibleContributionCount()).isZero();
        assertThat(entry.snapshot().featureVector().unknownCount()).isZero();
        assertThat(new FraudReplayer().replay(entry).identical()).isTrue();
    }

    /** D-C3: the latest outcome of a spot replaces its earlier ones; a spot only published is no evidence. */
    @Test
    void eachSpotCountsOnceByItsLatestOutcomeInTheWindow() {
        UUID reporter = fixedReporter();
        Instant at = Instant.parse("2026-07-28T08:00:00Z");
        UUID corrected = UUID.randomUUID();
        saveSpot(corrected, reporter, at.minus(Duration.ofMinutes(5)));
        append(corrected, OutcomeClassification.LIKELY_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 80, at);
        append(corrected, OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                at.plus(Duration.ofMinutes(20)));
        UUID rejected = UUID.randomUUID();
        saveSpot(rejected, reporter, at.minus(Duration.ofMinutes(5)));
        append(rejected, OutcomeClassification.UNKNOWN, OutcomeReason.VALIDATION_WINDOW_OPEN, 40, at);
        append(rejected, OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.MODERATOR_REJECTION, 95,
                at.plus(Duration.ofMinutes(30)));
        UUID onlyPublished = UUID.randomUUID();
        saveSpot(onlyPublished, reporter, at.minus(Duration.ofMinutes(5)));
        OutcomeHistoryRecord watermark = append(onlyPublished, OutcomeClassification.UNKNOWN,
                OutcomeReason.VALIDATION_WINDOW_OPEN, 40, at.plus(Duration.ofMinutes(40)));
        // Outside the 7-day window: not counted at all.
        UUID old = UUID.randomUUID();
        saveSpot(old, reporter, at.minus(Duration.ofDays(9)));
        append(old, OutcomeClassification.CONFIRMED_INCORRECT, OutcomeReason.NEGATIVE_VERIFICATION, 95,
                at.minus(Duration.ofDays(8)));

        Instant end = watermark.evaluatedAt();
        FraudReporterOutcomeAggregate aggregate = aggregates.aggregateReporterContributions(
                reporter, end, end.minus(Duration.ofDays(7)), watermark.recordId());

        assertThat(aggregate.eligibleContributionCount()).isEqualTo(2);
        assertThat(aggregate.confirmedCorrectCount()).isEqualTo(1);
        assertThat(aggregate.directConfirmedIncorrectCount()).isEqualTo(1);
        assertThat(aggregate.likelyIncorrectCount()).isZero();
        assertThat(aggregate.unknownCount()).isEqualTo(1);
        assertThat(aggregate.expiredWithoutEvidenceCount()).isZero();
    }

    private OutcomeHistoryRecord append(
            UUID spotId, OutcomeClassification classification, OutcomeReason reason, int confidence, Instant at) {
        OutcomeHistoryRecord record = outcomeRecord(spotId, classification, reason, confidence, at);
        outcomeHistory.append(record);
        return record;
    }

    private FraudLedgerEntry latest(ValidatedOutcomeForFraud candidate) {
        return ledger.findBySubject(subject(candidate.reporterUserId())).stream()
                .filter(entry -> entry.sourceOutcomeRecordId().equals(candidate.outcomeRecord().recordId()))
                .findFirst()
                .orElseThrow();
    }

    private static FraudSubject subject(UUID reporter) {
        return new FraudSubject(FraudSubjectType.USER, reporter);
    }

    private ValidatedOutcomeForFraud candidate(
            UUID reporterUserId,
            UUID spotId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        saveSpot(spotId, reporterUserId, evaluatedAt.minus(Duration.ofHours(2)));
        OutcomeHistoryRecord record = outcomeRecord(spotId, classification, reason, confidence, evaluatedAt);
        outcomeHistory.append(record);
        return new ValidatedOutcomeForFraud(record, reporterUserId);
    }

    private void saveSpot(UUID spotId, UUID ownerUserId, Instant now) {
        spots.save(new ParkingSpot(
                spotId,
                ownerUserId,
                UUID.randomUUID(),
                41.0082,
                28.9784,
                null,
                null,
                false,
                Set.of(VehicleType.SEDAN),
                ParkingContext.STREET_PARKING,
                LegalStatus.LEGAL,
                Set.of(),
                ParkingSpotStatus.ACTIVE,
                1.0,
                0,
                0,
                now.plus(Duration.ofMinutes(30)),
                now,
                now,
                null,
                now,
                now.plus(Duration.ofHours(24)),
                0,
                now,
                null,
                null));
    }

    private static OutcomeHistoryRecord outcomeRecord(
            UUID spotId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        Instant publishedAt = evaluatedAt.minus(Duration.ofMinutes(30));
        OutcomePolicyVersion policyVersion = OutcomePolicyVersion.of("outcome-policy-v1");
        OutcomeTimeline timeline = OutcomeTimeline.of(publishedAt, publishedAt.plus(Duration.ofMinutes(10)), List.of());
        OutcomeEvaluation evaluation = new OutcomeEvaluation(
                spotId,
                classification,
                OutcomeConfidence.of(confidence),
                reason,
                Set.of(reason),
                timeline,
                Duration.ofMinutes(60),
                false,
                policyVersion,
                evaluatedAt);
        OutcomeSnapshot snapshot = new OutcomeSnapshot(
                new OutcomeEvidence(
                        spotId,
                        ParkingSpotStatus.ACTIVE,
                        publishedAt.minusSeconds(30),
                        publishedAt,
                        publishedAt.plus(Duration.ofMinutes(10)),
                        evaluatedAt,
                        1,
                        0,
                        0.9,
                        timeline),
                new OutcomeEvaluationContext(evaluatedAt, policyVersion, Duration.ofMinutes(10)),
                evaluation);
        return new OutcomeHistoryRecord(
                UUID.randomUUID(),
                UUID.randomUUID(),
                spotId,
                policyVersion,
                "outcome-snapshot-v1",
                OutcomeEvaluationTrigger.PUBLICATION,
                UUID.randomUUID(),
                evaluatedAt,
                evaluatedAt,
                snapshot,
                classification,
                OutcomeConfidence.of(confidence),
                reason,
                false,
                evaluatedAt);
    }

    private static UUID fixedReporter() {
        return UUID.fromString("11111111-1111-1111-1111-111111111111");
    }
}
