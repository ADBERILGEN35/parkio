package com.parkio.parking.infrastructure.persistence.reward;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.RewardShadowApplicationService;
import com.parkio.parking.application.RewardShadowRowProcessor;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.RewardLedgerPort;
import com.parkio.parking.application.port.ValidatedOutcomeForRewardReadPort;
import com.parkio.parking.application.reward.RewardShadowProcessingResult;
import com.parkio.parking.application.reward.ValidatedOutcomeForReward;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.infrastructure.persistence.PendingRewardLedgerRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.jpa.PendingRewardLedgerJpaRepository;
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
import com.parkio.parking.reward.PendingRewardIntent;
import com.parkio.parking.reward.RewardReplayComparison;
import com.parkio.parking.reward.RewardReplayer;
import com.parkio.parking.reward.RewardSubject;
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
class RewardShadowPersistencePostgresIT {

    private static final DockerImageName POSTGIS_IMAGE = PostgisTestImages.dockerImageName();

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(POSTGIS_IMAGE)
            .withDatabaseName("parkio_reward_persistence_it")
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
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
    }

    @Autowired
    private ParkingSpotRepository spots;

    @Autowired
    private OutcomeHistoryPort outcomeHistory;

    @Autowired
    private RewardShadowRowProcessor processor;

    @Autowired
    private RewardLedgerPort ledger;

    @Autowired
    private PendingRewardLedgerJpaRepository jpa;

    @Autowired
    private ValidatedOutcomeForRewardReadPort outcomes;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private RewardShadowApplicationService rewardService;

    /** Outcomes whose ledger append fails in this test, like a bug or a broken row would. */
    private static final Set<UUID> FAILING_OUTCOMES = ConcurrentHashMap.newKeySet();

    private static final int FAILED_RUNS_BEFORE_SET_ASIDE = 5;

    @BeforeEach
    void cleanDatabase() {
        FAILING_OUTCOMES.clear();
        jdbc.update("DELETE FROM pending_reward_ledger");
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
        ValidatedOutcomeForReward failing = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForReward behind = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                Instant.parse("2026-07-28T09:05:00Z"));
        FAILING_OUTCOMES.add(failing.outcomeRecord().recordId());

        // A batch of one: the older, failing outcome takes the only place.
        for (int run = 0; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            assertThat(runOnce(1)).containsExactly(RewardShadowProcessingResult.Status.FAILED);
        }
        assertThat(runOnce(1)).containsExactly(RewardShadowProcessingResult.Status.APPENDED);
        assertThat(jpa.count()).isEqualTo(1);
        assertThat(latest(behind).sourceOutcomeRecordId()).isEqualTo(behind.outcomeRecord().recordId());

        // A day later it gets one run again; once it goes through, its failed runs are forgotten.
        FAILING_OUTCOMES.clear();
        jdbc.update("UPDATE reward_shadow_outcome_attempts SET next_attempt_at = now() - INTERVAL '1 second'");
        assertThat(runOnce(1)).containsExactly(RewardShadowProcessingResult.Status.APPENDED);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM reward_shadow_outcome_attempts", Long.class)).isZero();
    }

    /**
     * A spot is rewarded once: after another outcome of it got the ledger row, no claim hands out the outcome
     * that was set aside, so its failed runs must go with that write or they are counted as set aside for ever.
     */
    @Test
    void aSetAsideOutcomeIsForgottenOnceAnotherOutcomeOfItsSpotIsWritten() {
        UUID spotId = UUID.randomUUID();
        ValidatedOutcomeForReward failing = candidate(fixedReporter(), spotId,
                OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForReward otherSpot = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                Instant.parse("2026-07-28T09:10:00Z"));
        FAILING_OUTCOMES.add(failing.outcomeRecord().recordId());
        FAILING_OUTCOMES.add(otherSpot.outcomeRecord().recordId());
        for (int run = 0; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            runOnce(10);
        }
        assertThat(jdbc.queryForObject("SELECT count(*) FROM reward_shadow_outcome_attempts", Long.class)).isEqualTo(2);

        outcomeHistory.append(outcomeRecord(spotId, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95, Instant.parse("2026-07-28T09:05:00Z")));
        assertThat(runOnce(10)).containsExactly(RewardShadowProcessingResult.Status.APPENDED);

        assertThat(jdbc.queryForList("SELECT outcome_history_id FROM reward_shadow_outcome_attempts", UUID.class))
                .containsExactly(otherSpot.outcomeRecord().recordId());
    }

    /** PKDB-12: a row this build cannot read must not fail the rows claimed with it, nor keep its place. */
    @Test
    void outcomeThisBuildCannotReadIsSetAsideWithoutFailingTheOthers() {
        ValidatedOutcomeForReward unreadable = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
                Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForReward readable = candidate(fixedReporter(), UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT, OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95,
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

    /**
     * PKDB-12: the contribution id is one per spot and reporter, so two outcomes of one spot can be
     * claimed in one batch and the second collides with the first. That is a duplicate, and it must
     * leave the row's transaction usable rather than abort it.
     */
    @Test
    void secondOutcomeOfASpotInTheSameBatchIsADuplicateThatLeavesTheTransactionUsable() {
        UUID reporter = fixedReporter();
        UUID spotId = UUID.randomUUID();
        candidate(reporter, spotId, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95, Instant.parse("2026-07-28T10:00:00Z"));
        OutcomeHistoryRecord later = outcomeRecord(spotId, OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.MODERATOR_REJECTION, 95, Instant.parse("2026-07-28T10:30:00Z"));
        outcomeHistory.append(later);

        assertThat(runOnce(10)).containsExactly(
                RewardShadowProcessingResult.Status.APPENDED, RewardShadowProcessingResult.Status.DUPLICATE);
        assertThat(jpa.count()).isEqualTo(1);

        Long rows = new TransactionTemplate(transactionManager).execute(row -> {
            assertThat(rewardService.process(new ValidatedOutcomeForReward(later, reporter)).status())
                    .isEqualTo(RewardShadowProcessingResult.Status.DUPLICATE);
            return jdbc.queryForObject("SELECT count(*) FROM pending_reward_ledger", Long.class);
        });
        assertThat(rows).isEqualTo(1);
    }

    private List<RewardShadowProcessingResult.Status> runOnce(int limit) {
        return new TransactionTemplate(transactionManager).execute(tick ->
                outcomes.claimPendingReporterOutcomes(limit).stream()
                        .map(candidate -> processor.process(candidate).status())
                        .toList());
    }

    private List<ValidatedOutcomeForReward> claim(int limit) {
        return new TransactionTemplate(transactionManager)
                .execute(tick -> outcomes.claimPendingReporterOutcomes(limit));
    }

    @TestConfiguration
    static class FailingLedgerConfig {

        @Bean
        @Primary
        RewardLedgerPort failingRewardLedger(PendingRewardLedgerRepositoryAdapter adapter) {
            return new RewardLedgerPort() {
                @Override
                public void append(PendingRewardIntent intent) {
                    if (FAILING_OUTCOMES.contains(intent.sourceOutcomeRecordId())) {
                        throw new IllegalStateException("test: append fails");
                    }
                    adapter.append(intent);
                }

                @Override
                public Optional<PendingRewardIntent> findByEvaluationId(UUID evaluationId) {
                    return adapter.findByEvaluationId(evaluationId);
                }

                @Override
                public List<PendingRewardIntent> findBySubject(RewardSubject subject) {
                    return adapter.findBySubject(subject);
                }

                @Override
                public Optional<PendingRewardIntent> findLatestForContribution(UUID sourceContributionId) {
                    return adapter.findLatestForContribution(sourceContributionId);
                }
            };
        }
    }

    @Test
    void firstEligibleOutcomeCommitsOneLedgerIntent() {
        ValidatedOutcomeForReward candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        RewardShadowProcessingResult result = processor.process(candidate);

        assertThat(result.status()).isEqualTo(RewardShadowProcessingResult.Status.APPENDED);
        assertThat(jpa.count()).isEqualTo(1);
        assertThat(latest(candidate).calculatedAmount().value()).isGreaterThan(0);
    }

    /**
     * RewardShadowJob claims its batch in one transaction and appends each row in a new one, so the
     * claim must not block the ledger's foreign key checks or the spots' own updates.
     */
    @Test
    void claimedOutcomeIsAppendedWhileTheClaimTransactionIsOpen() {
        candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            RewardShadowProcessingResult.Status status = transactions.execute(claim -> {
                List<ValidatedOutcomeForReward> batch = outcomes.claimPendingReporterOutcomes(10);
                assertThat(batch).hasSize(1);
                try {
                    // A second instance skips the claimed row.
                    assertThat(pool.submit(() -> transactions.execute(
                                    other -> outcomes.claimPendingReporterOutcomes(10)))
                            .get(15, TimeUnit.SECONDS)).isEmpty();
                    RewardShadowProcessingResult result =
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

            assertThat(status).isEqualTo(RewardShadowProcessingResult.Status.APPENDED);
            assertThat(jpa.count()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void duplicateOutcomeDeliveryDoesNotCreateSecondIntent() {
        ValidatedOutcomeForReward candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        processor.process(candidate);
        RewardShadowProcessingResult duplicate = processor.process(candidate);

        assertThat(duplicate.status()).isEqualTo(RewardShadowProcessingResult.Status.DUPLICATE);
        assertThat(jpa.count()).isEqualTo(1);
    }

    @Test
    void sameEvidenceProcessedConcurrentlyProducesOneLogicalIntent() throws Exception {
        ValidatedOutcomeForReward candidate = candidate(
                fixedReporter(),
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<RewardShadowProcessingResult> first = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(candidate);
            });
            Future<RewardShadowProcessingResult> second = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(candidate);
            });
            start.countDown();

            List<RewardShadowProcessingResult.Status> statuses =
                    List.of(first.get(30, TimeUnit.SECONDS).status(), second.get(30, TimeUnit.SECONDS).status());
            assertThat(statuses).contains(RewardShadowProcessingResult.Status.APPENDED);
            assertThat(statuses).contains(RewardShadowProcessingResult.Status.DUPLICATE);
            assertThat(jpa.count()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void distinctOutcomesForSameSubjectPreserveBothIntentsAndReplayIdentically() throws Exception {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForReward first = candidate(
                reporter,
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForReward second = candidate(
                reporter,
                UUID.randomUUID(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                95,
                Instant.parse("2026-07-28T10:05:00Z"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<RewardShadowProcessingResult> left = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(first);
            });
            Future<RewardShadowProcessingResult> right = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(second);
            });
            start.countDown();

            assertThat(left.get(30, TimeUnit.SECONDS).status()).isEqualTo(RewardShadowProcessingResult.Status.APPENDED);
            assertThat(right.get(30, TimeUnit.SECONDS).status()).isEqualTo(RewardShadowProcessingResult.Status.APPENDED);
            assertThat(ledger.findBySubject(new RewardSubject(RewardSubject.Type.USER, reporter))).hasSize(2);
            for (PendingRewardIntent intent : ledger.findBySubject(new RewardSubject(RewardSubject.Type.USER, reporter))) {
                RewardReplayComparison replay = new RewardReplayer().replay(intent);
                assertThat(replay.identical()).isTrue();
            }
        } finally {
            pool.shutdownNow();
        }
    }

    private PendingRewardIntent latest(ValidatedOutcomeForReward candidate) {
        return ledger.findLatestForContribution(
                        com.parkio.parking.reward.ValidatedRewardContributionFactory
                                .reporterContribution(candidate.outcomeRecord(), candidate.reporterUserId())
                                .contributionId())
                .orElseThrow();
    }

    private ValidatedOutcomeForReward candidate(
            UUID reporterUserId,
            UUID spotId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        saveSpot(spotId, reporterUserId, evaluatedAt.minus(Duration.ofHours(2)));
        OutcomeHistoryRecord record = outcomeRecord(spotId, classification, reason, confidence, evaluatedAt);
        outcomeHistory.append(record);
        return new ValidatedOutcomeForReward(record, reporterUserId);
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
