package com.parkio.moderation.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static java.util.concurrent.TimeUnit.SECONDS;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.application.ModerationApplicationService;
import com.parkio.moderation.application.command.CreateReportCommand;
import com.parkio.moderation.application.command.ResolveCaseCommand;
import com.parkio.moderation.application.event.AiValidationCompletedEvent;
import com.parkio.moderation.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.moderation.application.event.ParkingSpotReviewFailedEvent;
import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.application.port.ModerationDecisionRepository;
import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationDecision;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.infrastructure.lifecycle.SpotReviewFailureExpiryJob;
import com.parkio.moderation.presentation.ModerationController;
import com.parkio.moderation.presentation.dto.AppealResponse;
import com.parkio.moderation.presentation.dto.CaseResponse;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeoutException;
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
import org.testcontainers.utility.DockerImageName;

/**
 * #814 on the real schema (Flyway V17, Hibernate validate): a spot whose review ended in
 * parking-service keeps its first failure, and its case is stored as EXPIRED with the reason and
 * refuses a late decision.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SpotReviewFailurePostgresIT {

    private static final Instant NOW = Instant.parse("2026-12-05T09:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_moderation_review_failure_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.gateway.internal-secret",
                () -> "test-only-parkio-gateway-internal-secret-0123456789");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
        // The expiry job exists here, but runs only when a test calls it.
        registry.add("parkio.moderation.review-failure-expiry.enabled", () -> "true");
        registry.add("parkio.moderation.review-failure-expiry.initial-delay-ms", () -> "3600000");
    }

    @Autowired
    private ModerationApplicationService service;

    @Autowired
    private ModerationCaseRepository cases;

    @Autowired
    private SpotReviewFailureRepository spotReviewFailures;

    @Autowired
    private ModerationDecisionRepository decisions;

    @Autowired
    private SpotReviewFailureExpiryJob expiryJob;

    @Autowired
    private PlatformTransactionManager transactionManager;

    @Autowired
    private ModerationController controller;

    @Autowired
    private JdbcTemplate jdbc;

    @Test
    void aSpotKeepsItsFirstReviewFailure() {
        UUID spot = UUID.randomUUID();

        inTransaction(() -> spotReviewFailures.record(spot, "STALE_BEFORE_PUBLICATION", NOW, NOW));
        inTransaction(() -> spotReviewFailures.record(spot, "MODERATION_RETRIES_EXHAUSTED", NOW, NOW));

        assertThat(spotReviewFailures.hasFailed(spot)).isTrue();
        assertThat(spotReviewFailures.hasFailed(UUID.randomUUID())).isFalse();
    }

    /**
     * The staff case view reads both from the stored records: who decided each case, and an approval
     * that reached parking-service after the spot's publishable deadline (the spot's review then failed
     * with STALE_BEFORE_PUBLICATION). A rejection of such a spot is not an approval that came too late.
     */
    @Test
    void theStaffViewReadsWhoDecidedAndAnApprovalThatCameTooLate() {
        UUID approver = UUID.randomUUID();
        UUID rejecter = UUID.randomUUID();
        ModerationCase lateApproval = cases.save(decidedSpotCase(ModerationStatus.REJECTED, ModerationAction.APPROVE));
        ModerationCase rejection = cases.save(decidedSpotCase(ModerationStatus.RESOLVED, ModerationAction.REJECT));
        ModerationCase approval = cases.save(decidedSpotCase(ModerationStatus.REJECTED, ModerationAction.APPROVE));
        decisions.save(ModerationDecision.record(lateApproval.id(), approver, ModerationAction.APPROVE, null, NOW));
        decisions.save(ModerationDecision.record(rejection.id(), rejecter, ModerationAction.REJECT, null, NOW));
        for (ModerationCase failed : List.of(lateApproval, rejection)) {
            inTransaction(() -> spotReviewFailures.record(failed.targetId(), "STALE_BEFORE_PUBLICATION", NOW, NOW));
        }
        List<ModerationCase> listed = List.of(lateApproval, rejection, approval);

        assertThat(spotReviewFailures.findReasons(List.of(lateApproval.targetId(), approval.targetId())))
                .containsOnly(Map.entry(lateApproval.targetId(), "STALE_BEFORE_PUBLICATION"));
        assertThat(service.lateApprovalsOf(listed)).containsExactly(lateApproval.id());
        // The third case has no stored decision (as if the record were missing): it shows no decider.
        assertThat(service.decidersOf(listed))
                .containsOnly(Map.entry(lateApproval.id(), approver), Map.entry(rejection.id(), rejecter));
    }

    /**
     * Owner decision D-P7 for staff erased before their ids were replaced on erasure: the id stayed on the
     * decision, the assignment and the appeal resolution, and every staff answer shows it as the sentinel.
     */
    @Test
    void aStaffMemberErasedBeforeTheirIdsWereReplacedIsAnsweredAsTheSentinel() {
        UUID erasedStaff = UUID.randomUUID();
        UUID keptStaff = UUID.randomUUID();
        String viewer = UUID.randomUUID().toString();
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, ?)", erasedStaff,
                Timestamp.from(NOW));
        ModerationCase byErased = cases.save(decidedUserCase(erasedStaff));
        ModerationCase byKept = cases.save(decidedUserCase(keptStaff));
        decisions.save(ModerationDecision.record(byErased.id(), erasedStaff, ModerationAction.DEDUCT_POINTS, null,
                NOW));
        decisions.save(ModerationDecision.record(byKept.id(), keptStaff, ModerationAction.DEDUCT_POINTS, null, NOW));
        UUID appealId = UUID.randomUUID();
        jdbc.update("INSERT INTO appeals (id, appeal_user_id, case_id, status, resolver_moderator_id, created_at, "
                + "resolved_at) VALUES (?, ?, ?, 'REJECTED', ?, ?, ?)", appealId, byErased.targetId(), byErased.id(),
                erasedStaff, Timestamp.from(NOW), Timestamp.from(NOW));

        CaseResponse erased = controller.getCase(viewer, "MODERATOR", byErased.id());
        CaseResponse kept = controller.getCase(viewer, "MODERATOR", byKept.id());
        AppealResponse appeal = controller.listAppeals(viewer, "ADMIN", null, null, null).stream()
                .filter(a -> a.id().equals(appealId))
                .findFirst()
                .orElseThrow();

        assertThat(erased.resolvedBy()).isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL);
        assertThat(erased.assignedModeratorId()).isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL);
        assertThat(appeal.resolverModeratorId()).isEqualTo(AccountErasureHandler.ERASED_USER_SENTINEL);
        assertThat(kept.resolvedBy()).isEqualTo(keptStaff);
        assertThat(kept.assignedModeratorId()).isEqualTo(keptStaff);
    }

    @Test
    void theCaseOfASpotWhoseReviewEndedIsStoredAsExpiredAndRefusesALateDecision() {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(new AiValidationCompletedEvent(UUID.randomUUID(), media, spot,
                "WARNING", 70, 55, 80, 70, List.of("FIRE_HYDRANT"), NOW));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        ParkingSpotReviewFailedEvent failure = new ParkingSpotReviewFailedEvent(UUID.randomUUID(), spot, media,
                "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION", NOW);

        service.handleParkingSpotReviewFailed(failure);
        service.handleParkingSpotReviewFailed(failure); // redelivery

        ModerationCase expired = cases.findById(caseId).orElseThrow();
        assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        assertThat(expired.resolutionAction()).isNull();
        assertThat(cases.findByStatus(ModerationStatus.EXPIRED)).extracting(ModerationCase::id).contains(caseId);
        assertThatThrownBy(() -> service.resolveCase(new ResolveCaseCommand(
                caseId, UUID.randomUUID(), ModerationAction.APPROVE, null, false)))
                .isInstanceOf(ModerationException.class)
                .extracting(e -> ((ModerationException) e).errorCode())
                .isEqualTo(ModerationErrorCode.CASE_EXPIRED);
        assertThat(cases.findById(caseId).orElseThrow().status()).isEqualTo(ModerationStatus.EXPIRED);
    }

    /**
     * The spot's AI result opens its case while the spot's review failure arrives on another
     * listener thread. The failure waits for the AI result's transaction, then closes its case.
     */
    @Test
    void aReviewFailureArrivingWhileAnAiResultOpensTheSpotsCaseClosesThatCase() throws Exception {
        UUID spot = UUID.randomUUID();

        boolean failureWaited = raceAgainstAnOpenTransaction(
                () -> service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot)),
                () -> service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(UUID.randomUUID(),
                        spot, null, "PENDING_REVIEW", "MODERATION_RETRIES_EXHAUSTED", NOW)));

        assertThat(failureWaited).isTrue();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot)).isEmpty();
        assertThat(cases.findByStatus(ModerationStatus.EXPIRED))
                .filteredOn(c -> c.targetId().equals(spot))
                .singleElement()
                .satisfies(expired -> assertThat(expired.expiryReason()).isEqualTo("MODERATION_RETRIES_EXHAUSTED"));
    }

    /** The other order: the AI result arrives while the failure is recorded. It waits, then opens no case. */
    @Test
    void anAiResultArrivingWhileTheSpotsReviewFailsOpensNoCase() throws Exception {
        UUID spot = UUID.randomUUID();

        boolean aiResultWaited = raceAgainstAnOpenTransaction(
                () -> service.handleParkingSpotReviewFailed(new ParkingSpotReviewFailedEvent(UUID.randomUUID(),
                        spot, null, "PENDING_REVIEW", "STALE_BEFORE_PUBLICATION", NOW)),
                () -> service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot)));

        assertThat(aiResultWaited).isTrue();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot)).isEmpty();
    }

    /**
     * The automatic refusal of a spot, against its AI result on another listener thread, in both orders: the
     * spot's case and its photo's case (found through the stored link) close, or the case never opens.
     */
    @Test
    void anAppliedAutomaticRefusalAndItsAiResultLeaveNoOpenCaseInEitherOrder() throws Exception {
        UUID media = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.MEDIA, media,
                ModerationReason.FAKE_PHOTO, null));
        service.createReport(new CreateReportCommand(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, spot,
                ModerationReason.ILLEGAL_OR_RISKY, null));

        boolean rejectionWaited = raceAgainstAnOpenTransaction(
                () -> service.handleAiValidationCompleted(refusal(media, spot)),
                () -> service.handleParkingSpotRejectionApplied(aiRejection(spot)));

        assertThat(rejectionWaited).isTrue();
        assertThat(cases.findByStatus(ModerationStatus.EXPIRED))
                .filteredOn(c -> c.targetId().equals(spot) || c.targetId().equals(media))
                .hasSize(2)
                .allSatisfy(expired -> assertThat(expired.expiryReason()).isEqualTo("AI_REJECTED"));

        UUID otherSpot = UUID.randomUUID();
        boolean resultWaited = raceAgainstAnOpenTransaction(
                () -> service.handleParkingSpotRejectionApplied(aiRejection(otherSpot)),
                () -> service.handleAiValidationCompleted(refusal(UUID.randomUUID(), otherSpot)));

        assertThat(resultWaited).isTrue();
        assertThat(cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, otherSpot)).isEmpty();
    }

    private static AiValidationCompletedEvent refusal(UUID media, UUID spot) {
        return new AiValidationCompletedEvent(UUID.randomUUID(), media, spot,
                "FAILED", 60, 29, 10, 65, List.of("NOT_A_PARKING_SPOT"), NOW);
    }

    private static ParkingSpotRejectionAppliedEvent aiRejection(UUID spot) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot, "AI", NOW);
    }

    /** A failure is recorded but its case was left open (a gap): the job closes the case. */
    @Test
    void theExpiryJobClosesTheOpenCaseOfARecordedReviewFailure() {
        UUID spot = UUID.randomUUID();
        service.handleAiValidationCompleted(legalRiskWarning(UUID.randomUUID(), spot));
        UUID caseId = cases.findActiveByTarget(ModerationTargetType.PARKING_SPOT, spot).orElseThrow().id();
        inTransaction(() -> spotReviewFailures.record(spot, "STALE_BEFORE_PUBLICATION", NOW, NOW)); // case left open
        assertThat(service.findFailedSpotsWithAnOpenCase(100)).contains(spot);

        assertThat(expiryJob.expireOpenCases()).isPositive();

        ModerationCase expired = cases.findById(caseId).orElseThrow();
        assertThat(expired.status()).isEqualTo(ModerationStatus.EXPIRED);
        assertThat(expired.expiryReason()).isEqualTo("STALE_BEFORE_PUBLICATION");
        assertThat(expired.resolutionAction()).isNull();
        assertThat(service.findFailedSpotsWithAnOpenCase(100)).doesNotContain(spot);
    }

    /**
     * Runs {@code first} in a transaction that stays open until {@code second}, on another thread,
     * has finished or has waited two seconds; then commits {@code first}. Returns whether
     * {@code second} was still waiting for {@code first} when {@code first} committed.
     */
    private boolean raceAgainstAnOpenTransaction(Runnable first, Runnable second) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            CountDownLatch firstRan = new CountDownLatch(1);
            CountDownLatch commitFirst = new CountDownLatch(1);
            Future<?> firstDone = pool.submit(() -> inTransaction(() -> {
                first.run();
                firstRan.countDown();
                awaitUninterruptibly(commitFirst);
            }));
            assertThat(firstRan.await(30, SECONDS)).isTrue();
            Future<?> secondDone = pool.submit(second);
            boolean secondWaited;
            try {
                secondDone.get(2, SECONDS);
                secondWaited = false;
            } catch (TimeoutException stillWaiting) {
                secondWaited = true;
            }
            commitFirst.countDown();
            firstDone.get(30, SECONDS);
            secondDone.get(30, SECONDS);
            return secondWaited;
        } finally {
            pool.shutdownNow();
        }
    }

    private static void awaitUninterruptibly(CountDownLatch latch) {
        try {
            latch.await(30, SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    private static AiValidationCompletedEvent legalRiskWarning(UUID media, UUID spot) {
        return new AiValidationCompletedEvent(UUID.randomUUID(), media, spot,
                "WARNING", 70, 55, 80, 70, List.of("FIRE_HYDRANT"), NOW);
    }

    private static ModerationCase decidedSpotCase(ModerationStatus status, ModerationAction action) {
        return new ModerationCase(UUID.randomUUID(), ModerationTargetType.PARKING_SPOT, UUID.randomUUID(), null,
                ModerationReason.AI_UNCERTAIN, ModerationSeverity.LOW, status, null, 0, action, null, NOW, NOW, NOW,
                null);
    }

    private static ModerationCase decidedUserCase(UUID staff) {
        return new ModerationCase(UUID.randomUUID(), ModerationTargetType.USER, UUID.randomUUID(), null,
                ModerationReason.ABUSE_REPORT, ModerationSeverity.HIGH, ModerationStatus.RESOLVED, staff, 1,
                ModerationAction.DEDUCT_POINTS, "repeated abuse", NOW, NOW, NOW, null);
    }

    private void inTransaction(Runnable work) {
        new TransactionTemplate(transactionManager).executeWithoutResult(status -> work.run());
    }
}
