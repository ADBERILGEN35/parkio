package com.parkio.parking.infrastructure.persistence.trust;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.AccountErasureHandler;
import com.parkio.parking.application.FraudShadowRowProcessor;
import com.parkio.parking.application.RewardShadowRowProcessor;
import com.parkio.parking.application.TrustShadowProjectionConflictException;
import com.parkio.parking.application.TrustShadowRowProcessor;
import com.parkio.parking.application.event.UserErasureRequestedEvent;
import com.parkio.parking.infrastructure.persistence.TrustShadowAttemptsAdapter;
import com.parkio.parking.application.fraud.ValidatedOutcomeForFraud;
import com.parkio.parking.application.port.FraudShadowObserverPort;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.RewardShadowObserverPort;
import com.parkio.parking.application.port.TrustLedgerPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.port.TrustSnapshotReadPort;
import com.parkio.parking.application.port.TrustSnapshotWritePort;
import com.parkio.parking.application.port.ValidatedOutcomeForFraudReadPort;
import com.parkio.parking.application.port.ValidatedOutcomeForRewardReadPort;
import com.parkio.parking.application.port.ValidatedOutcomeForTrustReadPort;
import com.parkio.parking.application.reward.ValidatedOutcomeForReward;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import com.parkio.parking.application.trust.TrustShadowPolicy;
import com.parkio.parking.application.trust.TrustShadowProcessingResult;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import com.parkio.parking.domain.LegalStatus;
import com.parkio.parking.domain.ParkingContext;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.VehicleType;
import com.parkio.parking.infrastructure.lifecycle.OutcomeHistoryRetention;
import com.parkio.parking.infrastructure.persistence.FraudShadowAttemptsAdapter;
import com.parkio.parking.infrastructure.persistence.OutcomeHistoryPeriod;
import com.parkio.parking.infrastructure.persistence.RewardShadowAttemptsAdapter;
import com.parkio.parking.infrastructure.persistence.TrustSnapshotRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.ValidatedOutcomeForFraudReadRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.ValidatedOutcomeForRewardReadRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.ValidatedOutcomeForTrustReadRepositoryAdapter;
import com.parkio.parking.infrastructure.persistence.jpa.OutcomeHistoryJpaRepository;
import com.parkio.parking.infrastructure.persistence.jpa.TrustLedgerJpaRepository;
import com.parkio.parking.infrastructure.persistence.jpa.TrustSnapshotJpaRepository;
import com.parkio.parking.infrastructure.persistence.trust.OutcomeHistoryRecordReader;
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
import com.parkio.parking.trust.TrustDomain;
import com.parkio.parking.trust.TrustEngine;
import com.parkio.parking.trust.TrustEvaluationContext;
import com.parkio.parking.trust.TrustLedgerEntry;
import com.parkio.parking.trust.TrustPolicyConfig;
import com.parkio.parking.trust.TrustReplayComparison;
import com.parkio.parking.trust.TrustReplayer;
import com.parkio.parking.trust.TrustSnapshot;
import com.parkio.parking.trust.TrustSnapshotSchemaVersion;
import com.parkio.parking.trust.TrustSubject;
import com.parkio.parking.trust.TrustSubjectType;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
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
class TrustShadowPersistencePostgresIT {

    private static final DockerImageName POSTGIS_IMAGE = PostgisTestImages.dockerImageName();

    @Container
    static final PostgreSQLContainer<?> POSTGIS = new PostgreSQLContainer<>(POSTGIS_IMAGE)
            .withDatabaseName("parkio_trust_persistence_it")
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
    private ParkingSpotRepository spots;

    @Autowired
    private OutcomeHistoryPort outcomeHistory;

    @Autowired
    private TrustShadowRowProcessor processor;

    @Autowired
    private RewardShadowRowProcessor rewardProcessor;

    @Autowired
    private FraudShadowRowProcessor fraudProcessor;

    @Autowired
    private AccountErasureHandler erasure;

    @Autowired
    private TrustLedgerJpaRepository trustLedgerJpa;

    @Autowired
    private TrustSnapshotJpaRepository trustSnapshotJpa;

    @Autowired
    private TrustLedgerPort ledgerPort;

    @Autowired
    private TrustSnapshotReadPort snapshotReadPort;

    @Autowired
    private ValidatedOutcomeForTrustReadPort outcomes;

    @Autowired
    private ValidatedOutcomeForRewardReadPort rewardOutcomes;

    @Autowired
    private ValidatedOutcomeForFraudReadPort fraudOutcomes;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private MeterRegistry meters;

    @Autowired
    private TrustShadowAttemptsAdapter attempts;

    @Autowired
    private RewardShadowAttemptsAdapter rewardAttempts;

    @Autowired
    private FraudShadowAttemptsAdapter fraudAttempts;

    @Autowired
    private OutcomeHistoryJpaRepository outcomeRows;

    @Autowired
    private OutcomeHistoryRecordReader historyReader;

    @Autowired
    private ParkingOwnerFence ownerFence;

    private static final AtomicBoolean FAIL_NEXT_SNAPSHOT_UPSERT = new AtomicBoolean(false);

    private static final AtomicBoolean FAIL_EVERY_SNAPSHOT_UPSERT = new AtomicBoolean(false);

    /** Runs inside the row transaction, after its ledger write and before its snapshot write. */
    private static final AtomicReference<Runnable> BEFORE_SNAPSHOT_WRITE = new AtomicReference<>(() -> { });

    private static final int FAILED_RUNS_BEFORE_SET_ASIDE = 5;

    @BeforeEach
    void cleanDatabase() {
        FAIL_NEXT_SNAPSHOT_UPSERT.set(false);
        FAIL_EVERY_SNAPSHOT_UPSERT.set(false);
        BEFORE_SNAPSHOT_WRITE.set(() -> { });
        jdbc.update("DELETE FROM trust_snapshot");
        jdbc.update("DELETE FROM trust_ledger");
        jdbc.update("DELETE FROM pending_reward_ledger");
        jdbc.update("DELETE FROM fraud_evaluation_ledger");
        jdbc.update("DELETE FROM outcome_history");
        jdbc.update("DELETE FROM parking_spot_status_history");
        jdbc.update("DELETE FROM parking_spots");
    }

    @Test
    void firstUpdateCommitsLedgerAndSnapshotAtomically() {
        ValidatedOutcomeForTrust candidate = candidate(
                fixedReporter(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        TrustShadowProcessingResult result = processor.process(candidate);

        assertThat(result.status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        assertThat(trustLedgerJpa.count()).isEqualTo(1);
        assertThat(trustSnapshotJpa.count()).isEqualTo(1);
        assertThat(snapshot(candidate).effectiveEvidenceCount()).isEqualTo(1);
    }

    /**
     * The outcome retention deletes a reporter's ledger rows with their outcomes and keeps the snapshot. The
     * reporter's next outcome adds to it; it used to start the reporter over, and the claim must not bring the
     * deleted period back.
     */
    @Test
    void afterTheRetentionAReporterKeepsTheirTrustAndOnlyOutcomesInsideThePeriodAreClaimed() {
        Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
        OutcomeHistoryPeriod year = new OutcomeHistoryPeriod(Duration.ofDays(365), Clock.systemUTC());
        for (int day = 400; day < 403; day++) {
            assertThat(processor.process(candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                    OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, now.minus(Duration.ofDays(day)))).status())
                    .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        }
        jdbc.update("UPDATE parking_spots SET status = 'EXPIRED'");
        assertThat(new OutcomeHistoryRetention(jdbc, ownerFence, transactionManager, year, true, false, 100)
                .deleteBatch(year.start(), 100)).isEqualTo(6);
        assertThat(trustLedgerJpa.count()).isZero();
        ValidatedOutcomeForTrust expired = candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, now.minus(Duration.ofDays(366)));
        ValidatedOutcomeForTrust recent = candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, now.minus(Duration.ofDays(364)));

        List<UUID> claimed = new TransactionTemplate(transactionManager).execute(tick -> List.of(
                        new ValidatedOutcomeForTrustReadRepositoryAdapter(outcomeRows, historyReader,
                                TrustShadowObserverPort.noop(), attempts,
                                new TrustShadowPolicy(TrustPolicyConfig.POLICY_VERSION), year, Clock.systemUTC())
                                .claimPendingReporterOutcomes(10).stream().map(ValidatedOutcomeForTrust::outcomeRecord),
                        new ValidatedOutcomeForRewardReadRepositoryAdapter(outcomeRows, historyReader,
                                RewardShadowObserverPort.noop(), rewardAttempts, year)
                                .claimPendingReporterOutcomes(10).stream().map(ValidatedOutcomeForReward::outcomeRecord),
                        new ValidatedOutcomeForFraudReadRepositoryAdapter(outcomeRows, historyReader,
                                FraudShadowObserverPort.noop(), fraudAttempts, year)
                                .claimPendingReporterFraudCandidates(10).stream()
                                .map(ValidatedOutcomeForFraud::outcomeRecord)).stream()
                .flatMap(records -> records).map(OutcomeHistoryRecord::recordId).toList());

        // Each of the three jobs takes the recent outcome and leaves the one past the period.
        UUID inside = recent.outcomeRecord().recordId();
        assertThat(claimed).containsExactly(inside, inside, inside).doesNotContain(expired.outcomeRecord().recordId());
        assertThat(processor.process(recent).status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        assertThat(snapshot(recent).effectiveEvidenceCount()).isEqualTo(4);
    }

    /** The reporter's oldest spot is kept because it has not ended; the spots after it go. */
    @Test
    void lateEvidenceKeepsTheTrustOfSpotsDeletedAfterOneThatIsKept() {
        Instant now = Instant.now().truncatedTo(ChronoUnit.MICROS);
        OutcomeHistoryPeriod year = new OutcomeHistoryPeriod(Duration.ofDays(365), Clock.systemUTC());
        ValidatedOutcomeForTrust oldest = null;
        for (int day : List.of(402, 401, 400)) {
            ValidatedOutcomeForTrust outcome = candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                    OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, now.minus(Duration.ofDays(day)));
            oldest = oldest == null ? outcome : oldest;
            assertThat(processor.process(outcome).status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        }
        jdbc.update("UPDATE parking_spots SET status = 'EXPIRED' WHERE id <> ?", oldest.outcomeRecord().parkingSpotId());
        assertThat(new OutcomeHistoryRetention(jdbc, ownerFence, transactionManager, year, true, false, 100)
                .deleteBatch(year.start(), 100)).isEqualTo(4);
        assertThat(trustLedgerJpa.count()).isEqualTo(1);

        ValidatedOutcomeForTrust late = candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, now.minus(Duration.ofDays(401)).minusSeconds(60));
        assertThat(processor.process(late).status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);

        assertThat(snapshot(late).effectiveEvidenceCount()).isEqualTo(4);
    }

    /** An outcome deleted between a claim and the count of its failed run has nothing left to count. */
    @Test
    void aFailedRunOnAnOutcomeThatIsGoneIsNotCountedAndDoesNotFailTheTick() {
        attempts.recordFailure(UUID.randomUUID(), TrustShadowFailureStage.SNAPSHOT_WRITE_FAILURE);

        assertThat(jdbc.queryForObject("SELECT count(*) FROM trust_shadow_outcome_attempts", Long.class)).isZero();
    }

    /**
     * TrustShadowJob claims its batch in one transaction and appends each row in a new one, so the
     * claim must not block the ledger's foreign key checks or the spots' own updates.
     */
    @Test
    void claimedOutcomeIsAppendedWhileTheClaimTransactionIsOpen() {
        candidate(
                fixedReporter(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        TransactionTemplate transactions = new TransactionTemplate(transactionManager);
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            TrustShadowProcessingResult.Status status = transactions.execute(claim -> {
                List<ValidatedOutcomeForTrust> batch = outcomes.claimPendingReporterOutcomes(10);
                assertThat(batch).hasSize(1);
                try {
                    // A second instance skips the claimed row.
                    assertThat(pool.submit(() -> transactions.execute(
                                    other -> outcomes.claimPendingReporterOutcomes(10)))
                            .get(15, TimeUnit.SECONDS)).isEmpty();
                    TrustShadowProcessingResult result =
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

            assertThat(status).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
            assertThat(trustLedgerJpa.count()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    /**
     * Most outcomes never become trust evidence (a spot that was just published, one that expired
     * unseen), so they never get a ledger row, which is the claim's only checkpoint.
     */
    @Test
    void outcomesThatAreNotTrustEvidenceDoNotHoldUpTheOnesBehindThem() {
        UUID reporter = fixedReporter();
        Instant oldest = Instant.parse("2026-07-28T09:00:00Z");
        candidate(reporter, OutcomeClassification.UNKNOWN, OutcomeReason.VALIDATION_WINDOW_OPEN, 45, oldest);
        candidate(reporter, OutcomeClassification.EXPIRED_WITHOUT_EVIDENCE,
                OutcomeReason.TIME_EXPIRED_NO_EVIDENCE, 55, oldest.plusSeconds(60));
        candidate(reporter, OutcomeClassification.LIKELY_INCORRECT,
                OutcomeReason.COMMUNITY_FILLED_REPORTS, 65, oldest.plusSeconds(120));
        ValidatedOutcomeForTrust evidence = candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, oldest.plusSeconds(180));

        // A batch smaller than the backlog in front of the evidence.
        List<ValidatedOutcomeForTrust> batch = new TransactionTemplate(transactionManager)
                .execute(claim -> outcomes.claimPendingReporterOutcomes(2));

        assertThat(batch).extracting(candidate -> candidate.outcomeRecord().recordId())
                .containsExactly(evidence.outcomeRecord().recordId());
    }

    @Test
    void outcomeThisBuildCannotReadDoesNotFailTheOutcomesClaimedWithIt() {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust unreadable = candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForTrust readable = candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95, Instant.parse("2026-07-28T09:05:00Z"));
        jdbc.update("UPDATE outcome_history SET trigger_type = 'ADDED_BY_A_NEWER_BUILD' WHERE id = ?",
                unreadable.outcomeRecord().recordId());
        double countedBefore = meters.counter("parkio.parking.trust.outcome.unreadable").count();

        List<ValidatedOutcomeForTrust> batch = new TransactionTemplate(transactionManager)
                .execute(claim -> outcomes.claimPendingReporterOutcomes(10));

        assertThat(batch).extracting(candidate -> candidate.outcomeRecord().recordId())
                .containsExactly(readable.outcomeRecord().recordId());
        // The row is claimed again on every run until it can be read, so it has to be visible.
        assertThat(meters.counter("parkio.parking.trust.outcome.unreadable").count()).isEqualTo(countedBefore + 1);
    }

    /** An unreadable outcome takes a place in every batch; a few of them must not keep all places. */
    @Test
    void unreadableOutcomeIsSetAsideAfterAFewRunsAndTriedAgainLater() {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust unreadable = candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, Instant.parse("2026-07-28T09:00:00Z"));
        ValidatedOutcomeForTrust readable = candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS, 95, Instant.parse("2026-07-28T09:05:00Z"));
        jdbc.update("UPDATE outcome_history SET trigger_type = 'ADDED_BY_A_NEWER_BUILD' WHERE id = ?",
                unreadable.outcomeRecord().recordId());
        double setAsideBefore = meters.counter("parkio.parking.trust.outcome.set_aside").count();

        // A batch of one: the older, unreadable outcome takes the only place.
        for (int run = 0; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            assertThat(claim(1)).isEmpty();
        }
        assertThat(claim(1)).extracting(candidate -> candidate.outcomeRecord().recordId())
                .containsExactly(readable.outcomeRecord().recordId());
        assertThat(meters.counter("parkio.parking.trust.outcome.set_aside").count()).isEqualTo(setAsideBefore + 1);
        assertThat(attempts.countSetAside()).isEqualTo(1);

        // A day later it gets one run again, so a build that can read it picks it up unaided.
        jdbc.update("UPDATE trust_shadow_outcome_attempts SET next_attempt_at = now() - INTERVAL '1 second'");
        assertThat(claim(1)).isEmpty();
        assertThat(claim(1)).hasSize(1);
    }

    /**
     * The snapshot write fails after the ledger row was written. Nothing of the outcome may stay,
     * or the ledger row alone would take it out of the claim; so it is run again, and set aside.
     */
    @Test
    void outcomeWhoseUpdateKeepsFailingIsWrittenInNoPartAndSetAside() {
        candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, Instant.parse("2026-07-28T10:00:00Z"));
        FAIL_EVERY_SNAPSHOT_UPSERT.set(true);

        for (int run = 0; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            new TransactionTemplate(transactionManager).executeWithoutResult(tick -> {
                assertThat(outcomes.claimPendingReporterOutcomes(10)).singleElement()
                        .extracting(row -> processor.process(row).status())
                        .isEqualTo(TrustShadowProcessingResult.Status.FAILED);
                // The count of failed runs must not depend on how the claiming run ends.
                tick.setRollbackOnly();
            });
        }

        assertThat(trustLedgerJpa.count()).isZero();
        assertThat(claim(10)).isEmpty();
    }

    /** Once a set-aside outcome goes through, it no longer counts as set aside. */
    @Test
    void setAsideOutcomeThatLaterSucceedsLeavesTheSetAsideCount() {
        candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, Instant.parse("2026-07-28T10:00:00Z"));
        FAIL_EVERY_SNAPSHOT_UPSERT.set(true);
        for (int run = 0; run < FAILED_RUNS_BEFORE_SET_ASIDE; run++) {
            new TransactionTemplate(transactionManager).executeWithoutResult(tick ->
                    outcomes.claimPendingReporterOutcomes(10).forEach(processor::process));
        }
        assertThat(attempts.countSetAside()).isEqualTo(1);

        FAIL_EVERY_SNAPSHOT_UPSERT.set(false);
        jdbc.update("UPDATE trust_shadow_outcome_attempts SET next_attempt_at = now() - INTERVAL '1 second'");
        new TransactionTemplate(transactionManager).executeWithoutResult(tick ->
                assertThat(outcomes.claimPendingReporterOutcomes(10)).singleElement()
                        .extracting(row -> processor.process(row).status())
                        .isEqualTo(TrustShadowProcessingResult.Status.APPENDED));

        assertThat(trustLedgerJpa.count()).isEqualTo(1);
        assertThat(attempts.countSetAside()).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM trust_shadow_outcome_attempts", Long.class)).isZero();
    }

    private List<ValidatedOutcomeForTrust> claim(int limit) {
        return new TransactionTemplate(transactionManager)
                .execute(tick -> outcomes.claimPendingReporterOutcomes(limit));
    }

    /**
     * A run reads each outcome's owner when it claims its batch. An owner whose erasure finishes
     * before the row's turn must not be written afterwards, by any of the three shadow writers.
     */
    @Test
    void outcomeClaimedBeforeItsOwnersErasureIsNotWrittenUnderTheErasedUser() {
        UUID erased = UUID.randomUUID();
        UUID bystander = UUID.randomUUID();
        Instant evaluatedAt = Instant.parse("2026-07-28T10:00:00Z");
        candidate(erased, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, evaluatedAt);
        candidate(bystander, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, evaluatedAt.plusSeconds(60));
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            new TransactionTemplate(transactionManager).executeWithoutResult(claim -> {
                List<ValidatedOutcomeForTrust> batch = outcomes.claimPendingReporterOutcomes(10);
                assertThat(batch).hasSize(2);
                try {
                    // The open claim does not hold the erasure up.
                    pool.submit(() -> erasure.handle(new UserErasureRequestedEvent(
                                    UUID.randomUUID(), UUID.randomUUID(), erased, Instant.now())))
                            .get(15, TimeUnit.SECONDS);
                    for (ValidatedOutcomeForTrust row : batch) {
                        pool.submit(() -> {
                            processor.process(row);
                            rewardProcessor.process(
                                    new ValidatedOutcomeForReward(row.outcomeRecord(), row.reporterUserId()));
                            fraudProcessor.process(
                                    new ValidatedOutcomeForFraud(row.outcomeRecord(), row.reporterUserId()));
                        }).get(15, TimeUnit.SECONDS);
                    }
                } catch (Exception ex) {
                    throw new AssertionError("A shadow writer or the erasure did not finish", ex);
                }
            });
        } finally {
            pool.shutdownNow();
        }

        Map<String, Long> rowsOfTheErasedUser = new LinkedHashMap<>();
        for (String subject : List.of("trust_ledger WHERE subject_id", "trust_snapshot WHERE subject_id",
                "pending_reward_ledger WHERE reward_subject_id", "fraud_evaluation_ledger WHERE subject_id")) {
            String count = "SELECT count(*) FROM " + subject + " = ?";
            assertThat(jdbc.queryForObject(count, Long.class, bystander)).as(subject).isPositive();
            rowsOfTheErasedUser.put(subject, jdbc.queryForObject(count, Long.class, erased));
        }
        assertThat(rowsOfTheErasedUser.values()).as(rowsOfTheErasedUser.toString()).containsOnly(0L);
        // D-C1: its spot now belongs to the erased-user sentinel, whose outcomes no claim hands out.
        assertNothingIsClaimed();
    }

    /** D-C1 (PKTRUST-11): outcomes of spots whose owner was erased never feed one sentinel reporter. */
    @Test
    void outcomesOfSpotsOwnedByTheErasedUserSentinelAreNotClaimed() {
        Instant evaluatedAt = Instant.parse("2026-07-28T10:00:00Z");
        candidate(AccountErasureHandler.ERASED_USER_SENTINEL, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, evaluatedAt);
        ValidatedOutcomeForTrust owned = candidate(fixedReporter(), OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, evaluatedAt.plusSeconds(60));
        UUID ownedOutcome = owned.outcomeRecord().recordId();

        TransactionTemplate tick = new TransactionTemplate(transactionManager);
        List<ValidatedOutcomeForTrust> trust = tick.execute(claim -> outcomes.claimPendingReporterOutcomes(10));
        List<ValidatedOutcomeForReward> reward = tick.execute(claim -> rewardOutcomes.claimPendingReporterOutcomes(10));
        List<ValidatedOutcomeForFraud> fraud =
                tick.execute(claim -> fraudOutcomes.claimPendingReporterFraudCandidates(10));
        assertThat(trust).extracting(row -> row.outcomeRecord().recordId()).containsExactly(ownedOutcome);
        assertThat(reward).extracting(row -> row.outcomeRecord().recordId()).containsExactly(ownedOutcome);
        assertThat(fraud).extracting(row -> row.outcomeRecord().recordId()).containsExactly(ownedOutcome);
    }

    private void assertNothingIsClaimed() {
        TransactionTemplate tick = new TransactionTemplate(transactionManager);
        List<ValidatedOutcomeForTrust> trust = tick.execute(claim -> outcomes.claimPendingReporterOutcomes(10));
        List<ValidatedOutcomeForReward> reward = tick.execute(claim -> rewardOutcomes.claimPendingReporterOutcomes(10));
        List<ValidatedOutcomeForFraud> fraud =
                tick.execute(claim -> fraudOutcomes.claimPendingReporterFraudCandidates(10));
        assertThat(trust).isEmpty();
        assertThat(reward).isEmpty();
        assertThat(fraud).isEmpty();
    }

    /**
     * The other order: a row transaction has passed the owner fence and is writing when the
     * owner's erasure starts. The erasure waits for that transaction and then deletes what it
     * wrote (D-C1), so nothing of the erased user stays, under any id.
     */
    @Test
    void erasureThatStartsWhileARowTransactionHoldsTheFenceWaitsAndDeletesItsRows() throws Exception {
        UUID erased = UUID.randomUUID();
        candidate(erased, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, Instant.parse("2026-07-28T10:00:00Z"));
        List<ValidatedOutcomeForTrust> batch = new TransactionTemplate(transactionManager)
                .execute(claim -> outcomes.claimPendingReporterOutcomes(10));
        assertThat(batch).hasSize(1);
        CountDownLatch rowWriting = new CountDownLatch(1);
        CountDownLatch releaseRow = new CountDownLatch(1);
        BEFORE_SNAPSHOT_WRITE.set(() -> {
            rowWriting.countDown();
            try {
                releaseRow.await(15, TimeUnit.SECONDS);
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
            }
        });
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<?> row = pool.submit(() -> processor.process(batch.get(0)));
            assertThat(rowWriting.await(15, TimeUnit.SECONDS)).isTrue();
            Future<?> erasing = pool.submit(() -> erasure.handle(new UserErasureRequestedEvent(
                    UUID.randomUUID(), UUID.randomUUID(), erased, Instant.now())));
            awaitAWaitingAdvisoryLock();
            assertThat(erasing.isDone()).as("erasure waits for the row transaction").isFalse();

            releaseRow.countDown();
            row.get(15, TimeUnit.SECONDS);
            erasing.get(15, TimeUnit.SECONDS);
        } finally {
            releaseRow.countDown();
            pool.shutdownNow();
        }

        assertThat(jdbc.queryForObject("SELECT count(*) FROM trust_ledger", Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT count(*) FROM trust_snapshot", Long.class)).isZero();
        assertNothingIsClaimed();
    }

    /** Until some session waits for an advisory lock that another holds: here, the erasure's fence. */
    private void awaitAWaitingAdvisoryLock() throws InterruptedException {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
        while (jdbc.queryForObject(
                "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted", Long.class) == 0) {
            if (System.nanoTime() > deadline) {
                throw new AssertionError("The erasure never waited for the owner fence");
            }
            Thread.sleep(20);
        }
    }

    @Test
    void laterUpdateAppendsNewLedgerRowAndUpdatesDerivedSnapshot() {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust first = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForTrust second = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                80,
                Instant.parse("2026-07-28T10:10:00Z"));

        processor.process(first);
        TrustSnapshot afterFirst = snapshot(first);
        processor.process(second);

        assertThat(trustLedgerJpa.count()).isEqualTo(2);
        TrustSnapshot afterSecond = snapshot(second);
        assertThat(afterSecond.effectiveEvidenceCount()).isEqualTo(afterFirst.effectiveEvidenceCount() + 1);
        assertThat(afterSecond.score().basisPoints()).isGreaterThanOrEqualTo(afterFirst.score().basisPoints());
        assertThat(ledgerPort.findBySubject(subject(reporter))).hasSize(2);
    }

    @Test
    void duplicateEvidenceDoesNotMutateExistingSnapshot() {
        ValidatedOutcomeForTrust candidate = candidate(
                fixedReporter(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        processor.process(candidate);
        TrustSnapshot snapshot = snapshot(candidate);
        TrustShadowProcessingResult duplicate = processor.process(candidate);

        assertThat(duplicate.status()).isEqualTo(TrustShadowProcessingResult.Status.DUPLICATE);
        assertThat(trustLedgerJpa.count()).isEqualTo(1);
        assertThat(snapshot(candidate)).isEqualTo(snapshot);
    }

    @Test
    void snapshotFailureRollsBackLedgerAppendBeforeRetrySucceeds() {
        ValidatedOutcomeForTrust candidate = candidate(
                fixedReporter(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));

        FAIL_NEXT_SNAPSHOT_UPSERT.set(true);

        TrustShadowProcessingResult result = processor.process(candidate);

        assertThat(result.status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        assertThat(trustLedgerJpa.count()).isEqualTo(1);
        assertThat(trustSnapshotJpa.count()).isEqualTo(1);
    }

    @Test
    void concurrentSameEvidenceProducesOneLogicalLedgerEntry() throws Exception {
        ValidatedOutcomeForTrust candidate = candidate(
                fixedReporter(),
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<TrustShadowProcessingResult> first = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(candidate);
            });
            Future<TrustShadowProcessingResult> second = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(candidate);
            });
            start.countDown();

            List<TrustShadowProcessingResult.Status> statuses =
                    List.of(first.get(30, TimeUnit.SECONDS).status(), second.get(30, TimeUnit.SECONDS).status());
            assertThat(statuses).contains(TrustShadowProcessingResult.Status.APPENDED);
            assertThat(statuses).contains(TrustShadowProcessingResult.Status.DUPLICATE);
            assertThat(trustLedgerJpa.count()).isEqualTo(1);
            assertThat(snapshot(candidate).effectiveEvidenceCount()).isEqualTo(1);
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentDistinctEvidencePreservesBothUpdatesAndMatchesReplay() throws Exception {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust seed = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T09:55:00Z"));
        processor.process(seed);

        ValidatedOutcomeForTrust first = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                80,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForTrust second = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                95,
                Instant.parse("2026-07-28T10:05:00Z"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<TrustShadowProcessingResult> left = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(first);
            });
            Future<TrustShadowProcessingResult> right = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(second);
            });
            start.countDown();

            TrustShadowProcessingResult leftResult = reprocessIfSnapshotConflict(left.get(30, TimeUnit.SECONDS), first);
            TrustShadowProcessingResult rightResult = reprocessIfSnapshotConflict(right.get(30, TimeUnit.SECONDS), second);
            assertAppended(leftResult, "left/earlier evidence");
            assertAppended(rightResult, "right/later evidence");
            assertThat(ledgerPort.findBySubject(subject(reporter))).hasSize(3);
            assertThat(snapshot(first)).isEqualTo(rebuild(subject(reporter)));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void sequentialLaterThenEarlierEvidencePreservesBothAndMatchesReplay() {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust seed = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T09:55:00Z"));
        ValidatedOutcomeForTrust later = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                95,
                Instant.parse("2026-07-28T10:05:00Z"));
        ValidatedOutcomeForTrust earlier = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                80,
                Instant.parse("2026-07-28T10:00:00Z"));

        assertAppended(processor.process(seed), "seed");
        assertAppended(processor.process(later), "later evidence first");
        assertAppended(processor.process(earlier), "earlier evidence after later");
        assertThat(processor.process(earlier).status()).isEqualTo(TrustShadowProcessingResult.Status.DUPLICATE);
        assertThat(ledgerPort.findBySubject(subject(reporter))).hasSize(3);
        assertThat(snapshot(earlier)).isEqualTo(rebuild(subject(reporter)));
    }

    @Test
    void concurrentDistinctEvidenceReversedSubmitOrderPreservesBothAndMatchesReplay() throws Exception {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust seed = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T09:55:00Z"));
        processor.process(seed);

        ValidatedOutcomeForTrust first = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                80,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForTrust second = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                95,
                Instant.parse("2026-07-28T10:05:00Z"));

        ExecutorService pool = Executors.newFixedThreadPool(2);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<TrustShadowProcessingResult> right = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(second);
            });
            Future<TrustShadowProcessingResult> left = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(first);
            });
            start.countDown();

            TrustShadowProcessingResult leftResult = reprocessIfSnapshotConflict(left.get(30, TimeUnit.SECONDS), first);
            TrustShadowProcessingResult rightResult = reprocessIfSnapshotConflict(right.get(30, TimeUnit.SECONDS), second);
            assertAppended(leftResult, "reversed-submit earlier evidence");
            assertAppended(rightResult, "reversed-submit later evidence");
            assertThat(ledgerPort.findBySubject(subject(reporter))).hasSize(3);
            assertThat(snapshot(first)).isEqualTo(rebuild(subject(reporter)));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void concurrentThreeDistinctEvidencePreservesAllAndMatchesReplay() throws Exception {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust seed = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T09:55:00Z"));
        processor.process(seed);

        ValidatedOutcomeForTrust first = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                80,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForTrust second = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                95,
                Instant.parse("2026-07-28T10:05:00Z"));
        ValidatedOutcomeForTrust third = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                82,
                Instant.parse("2026-07-28T10:10:00Z"));

        ExecutorService pool = Executors.newFixedThreadPool(3);
        CountDownLatch start = new CountDownLatch(1);
        try {
            Future<TrustShadowProcessingResult> one = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(first);
            });
            Future<TrustShadowProcessingResult> two = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(second);
            });
            Future<TrustShadowProcessingResult> three = pool.submit(() -> {
                start.await(5, TimeUnit.SECONDS);
                return processor.process(third);
            });
            start.countDown();

            TrustShadowProcessingResult firstResult = reprocessIfSnapshotConflict(one.get(30, TimeUnit.SECONDS), first);
            TrustShadowProcessingResult secondResult = reprocessIfSnapshotConflict(two.get(30, TimeUnit.SECONDS), second);
            TrustShadowProcessingResult thirdResult = reprocessIfSnapshotConflict(three.get(30, TimeUnit.SECONDS), third);
            assertAppended(firstResult, "three-way first");
            assertAppended(secondResult, "three-way second");
            assertAppended(thirdResult, "three-way third");
            assertThat(ledgerPort.findBySubject(subject(reporter))).hasSize(4);
            assertThat(snapshot(first)).isEqualTo(rebuild(subject(reporter)));
        } finally {
            pool.shutdownNow();
        }
    }

    @Test
    void replayAndDryRunRebuildDoNotMutateLedgerOrProjection() {
        UUID reporter = fixedReporter();
        ValidatedOutcomeForTrust first = candidate(
                reporter,
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95,
                Instant.parse("2026-07-28T10:00:00Z"));
        ValidatedOutcomeForTrust second = candidate(
                reporter,
                OutcomeClassification.LIKELY_CORRECT,
                OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                80,
                Instant.parse("2026-07-28T10:10:00Z"));

        processor.process(first);
        processor.process(second);
        long ledgerCount = trustLedgerJpa.count();
        TrustSnapshot stored = snapshot(second);
        List<TrustLedgerEntry> ledger = ledgerPort.findBySubject(subject(reporter));

        TrustReplayComparison replay = new TrustReplayer().replay(ledger.get(0));
        TrustSnapshot rebuilt = rebuild(subject(reporter));

        assertThat(replay.identical()).isTrue();
        assertThat(rebuilt).isEqualTo(stored);
        assertThat(trustLedgerJpa.count()).isEqualTo(ledgerCount);
        assertThat(snapshot(second)).isEqualTo(stored);
        assertThat(rebuilt.score().basisPoints() + 1).isNotEqualTo(stored.score().basisPoints());
    }

    private TrustShadowProcessingResult reprocessIfSnapshotConflict(
            TrustShadowProcessingResult result,
            ValidatedOutcomeForTrust candidate) {
        if (result.status() == TrustShadowProcessingResult.Status.FAILED
                && result.failureStage().orElse(null) == TrustShadowFailureStage.SNAPSHOT_CONFLICT) {
            return processor.process(candidate);
        }
        return result;
    }

    private static void assertAppended(TrustShadowProcessingResult result, String label) {
        assertThat(result.status())
                .as("%s status=%s stage=%s", label, result.status(), result.failureStage())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
    }

    private TrustSnapshot rebuild(TrustSubject subject) {
        List<TrustLedgerEntry> ledger = ledgerPort.findBySubject(subject);
        TrustEngine engine = new TrustEngine();
        TrustSnapshot snapshot = engine.initialSnapshot(
                subject,
                TrustDomain.PARKING_REPORT_ACCURACY,
                new TrustEvaluationContext(
                        ledger.get(0).evaluatedAt(),
                        TrustPolicyConfig.POLICY_VERSION,
                        TrustSnapshotSchemaVersion.V1));
        for (TrustLedgerEntry entry : ledger) {
            snapshot = engine.evaluate(
                            snapshot,
                            entry.evidence(),
                            new TrustEvaluationContext(
                                    entry.evaluatedAt(),
                                    entry.trustPolicyVersion(),
                                    entry.snapshotSchemaVersion()))
                    .resultingSnapshot();
        }
        return snapshot;
    }

    private TrustSnapshot snapshot(ValidatedOutcomeForTrust candidate) {
        return snapshotReadPort.findBySubjectAndDomain(
                        subject(candidate.reporterUserId()),
                        TrustDomain.PARKING_REPORT_ACCURACY)
                .orElseThrow();
    }

    private static TrustSubject subject(UUID reporter) {
        return new TrustSubject(TrustSubjectType.REPORTER, reporter);
    }

    private ValidatedOutcomeForTrust candidate(
            UUID reporterUserId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        UUID spotId = UUID.randomUUID();
        saveSpot(spotId, reporterUserId, evaluatedAt.minus(Duration.ofHours(2)));
        OutcomeHistoryRecord record = outcomeRecord(spotId, classification, reason, confidence, evaluatedAt);
        outcomeHistory.append(record);
        return new ValidatedOutcomeForTrust(record, reporterUserId);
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
                Instant.now().truncatedTo(ChronoUnit.MICROS));
    }

    private static UUID fixedReporter() {
        return UUID.fromString("11111111-1111-1111-1111-111111111111");
    }

    @TestConfiguration
    static class ControllableSnapshotWriteConfig {
        @Bean
        @Primary
        TrustSnapshotWritePort controllableTrustSnapshotWrites(TrustSnapshotRepositoryAdapter adapter) {
            return new TrustSnapshotWritePort() {
                @Override
                public Optional<TrustSnapshot> lock(TrustSubject subject, TrustDomain domain) {
                    return adapter.lock(subject, domain);
                }

                @Override
                public void upsert(TrustSnapshot snapshot) {
                    if (FAIL_EVERY_SNAPSHOT_UPSERT.get()) {
                        throw new IllegalStateException("forced test failure");
                    }
                    if (FAIL_NEXT_SNAPSHOT_UPSERT.compareAndSet(true, false)) {
                        throw new TrustShadowProjectionConflictException(
                                "forced test conflict", new RuntimeException("forced"));
                    }
                    BEFORE_SNAPSHOT_WRITE.get().run();
                    adapter.upsert(snapshot);
                }
            };
        }
    }
}
