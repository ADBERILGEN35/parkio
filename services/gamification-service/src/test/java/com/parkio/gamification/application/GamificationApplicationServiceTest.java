package com.parkio.gamification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gamification.application.event.ModerationCaseResolvedEvent;
import com.parkio.gamification.application.event.ModerationDecisionReversedEvent;
import com.parkio.gamification.application.event.ParkingSpotActivatedEvent;
import com.parkio.gamification.application.event.ParkingSpotClaimUndoneEvent;
import com.parkio.gamification.application.event.ParkingSpotClaimedEvent;
import com.parkio.gamification.application.event.ParkingSpotCreatedEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.gamification.application.event.ParkingSpotVerifiedEvent;
import com.parkio.gamification.application.port.GamificationOwnerFence;
import com.parkio.gamification.application.port.InboxEventRepository;
import com.parkio.gamification.application.port.LevelRuleRepository;
import com.parkio.gamification.application.port.OutboxEventAppender;
import com.parkio.gamification.application.port.PenaltyRuleRepository;
import com.parkio.gamification.application.port.PointTransactionRepository;
import com.parkio.gamification.application.port.ProducerMilestoneRepository;
import com.parkio.gamification.application.port.RewardRuleRepository;
import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository;
import com.parkio.gamification.application.port.ReversalMarkRepository;
import com.parkio.gamification.application.port.TrustAdjustmentRepository;
import com.parkio.gamification.application.port.TrustRuleRepository;
import com.parkio.gamification.application.port.TrustScoreRepository;
import com.parkio.gamification.application.port.UserLevelProgressRepository;
import com.parkio.gamification.domain.AccessPolicy;
import com.parkio.gamification.domain.LevelRule;
import com.parkio.gamification.domain.PenaltyRule;
import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import com.parkio.gamification.domain.RewardRule;
import com.parkio.gamification.domain.TrustAdjustment;
import com.parkio.gamification.domain.TrustRule;
import com.parkio.gamification.domain.TrustScore;
import com.parkio.gamification.domain.UserLevelProgress;
import com.parkio.gamification.domain.event.GamificationEvent;
import com.parkio.gamification.domain.event.PointsDeductedEvent;
import com.parkio.gamification.domain.event.PointsEarnedEvent;
import com.parkio.gamification.domain.event.TrustScoreUpdatedEvent;
import com.parkio.gamification.domain.event.UserLevelChangedEvent;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/**
 * Behavioural unit tests for {@link GamificationApplicationService} using in-memory
 * fake ports (seeded with the same rule data Flyway provides) — no Spring, no DB.
 */
class GamificationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");
    /** When the trust ledger migration ran (the fake's {@code trust_ledger_start}). */
    private static final Instant LEDGER_START = NOW.minusSeconds(86_400);

    private FakeProgressRepository progress;
    private FakeTransactionRepository transactions;
    private FakeLevelRuleRepository levelRules;
    private FakeRewardRuleRepository rewardRules;
    private FakePenaltyRuleRepository penaltyRules;
    private FakeTrustScoreRepository trustScores;
    private FakeTrustRuleRepository trustRules;
    private FakeTrustAdjustments trustAdjustments;
    private FakeReversalMarks reversalMarks;
    private FakeInboxRepository inbox;
    private FakeOutbox outbox;
    private FakeSpotRejections spotRejections;
    private FakeMilestones milestones;
    private final java.util.Set<UUID> erased = new java.util.HashSet<>();
    /** Fence and row-lock calls in order, to check the lock order erasure relies on. */
    private final List<String> lockOrder = new ArrayList<>();
    private GamificationApplicationService service;

    @BeforeEach
    void setUp() {
        progress = new FakeProgressRepository();
        transactions = new FakeTransactionRepository();
        levelRules = new FakeLevelRuleRepository();
        rewardRules = new FakeRewardRuleRepository();
        penaltyRules = new FakePenaltyRuleRepository();
        trustScores = new FakeTrustScoreRepository();
        trustRules = new FakeTrustRuleRepository();
        trustAdjustments = new FakeTrustAdjustments();
        reversalMarks = new FakeReversalMarks();
        inbox = new FakeInboxRepository();
        outbox = new FakeOutbox();
        spotRejections = new FakeSpotRejections(lockOrder);
        milestones = new FakeMilestones();
        service = new GamificationApplicationService(progress, transactions, levelRules, rewardRules,
                penaltyRules, trustScores, trustRules, trustAdjustments, reversalMarks, inbox, outbox,
                new GamificationOwnerFence() {
                    @Override public boolean admitWrite(java.util.UUID userId) {
                        lockOrder.add("fence");
                        return !erased.contains(userId);
                    }
                    @Override public void holdForErasure(java.util.UUID userId) {}
                },
                spotRejections, milestones,
                new LeaderboardSettings(20, 100), Clock.fixed(NOW, ZoneOffset.UTC));
    }

    @Test
    void unknownUserGetsDefaultProgress() {
        UserLevelProgress p = service.getProgress(UUID.randomUUID());

        assertThat(p.totalPoints()).isZero();
        assertThat(p.currentLevel()).isEqualTo(1);
        // Reading must not persist a row.
        assertThat(progress.byUser).isEmpty();
    }

    @Test
    void createdEventWithActiveOrMissingStatusAwardsOwnerFivePointsOnce() {
        UUID owner = UUID.randomUUID();
        ParkingSpotCreatedEvent event = new ParkingSpotCreatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, "ACTIVE", NOW);

        service.handleParkingSpotCreated(event);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(5);
        assertThat(transactions.all).hasSize(1);
    }

    @Test
    void legacyCreatedEventWithoutStatusStillAwards() {
        UUID owner = UUID.randomUUID();
        ParkingSpotCreatedEvent event = new ParkingSpotCreatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, null, NOW);

        service.handleParkingSpotCreated(event);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(5);
    }

    @Test
    void pendingValidationCreatedEventDoesNotAward() {
        UUID owner = UUID.randomUUID();
        ParkingSpotCreatedEvent event = new ParkingSpotCreatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, "PENDING_VALIDATION", NOW);

        service.handleParkingSpotCreated(event);

        assertThat(progress.byUser).doesNotContainKey(owner);
        assertThat(transactions.all).isEmpty();
    }

    @Test
    void activatedEventAwardsOwnerFivePointsOnce() {
        UUID owner = UUID.randomUUID();
        ParkingSpotActivatedEvent event = new ParkingSpotActivatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, NOW);

        service.handleParkingSpotActivated(event);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(5);
        assertThat(transactions.all).hasSize(1);
    }

    /**
     * notification-service adds this reward to its notice of the publication, and finds that notice by these
     * two fields (docs/architecture/event-contracts.md, ParkingSpotActivatedEvent).
     */
    @Test
    void activationRewardNamesTheActivationItWasPaidFor() {
        UUID owner = UUID.randomUUID();
        ParkingSpotActivatedEvent event = new ParkingSpotActivatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, NOW);

        service.handleParkingSpotActivated(event);

        assertThat(outbox.eventsOfType("PointsEarned")).singleElement()
                .isInstanceOfSatisfying(PointsEarnedEvent.class, earned -> {
                    assertThat(earned.userId()).isEqualTo(owner);
                    assertThat(earned.points()).isEqualTo(5);
                    assertThat(earned.sourceType()).isEqualTo(PointSourceType.PARKING_UPLOAD);
                    assertThat(earned.relatedEventId()).isEqualTo(event.eventId());
                });
    }

    @Test
    void duplicateEventIsSkipped() {
        UUID owner = UUID.randomUUID();
        ParkingSpotCreatedEvent event = new ParkingSpotCreatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, "ACTIVE", NOW);

        service.handleParkingSpotCreated(event);
        service.handleParkingSpotCreated(event); // redelivery

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(5);
        assertThat(transactions.all).hasSize(1);
    }


    /**
     * F-31: semantically repeated actions with distinct fabricated event IDs still
     * award. Inbox idempotency is per eventId — this is the current contract, not a
     * demonstrated invariant violation.
     */
    @Test
    void f31DistinctEventIdsStillAwardSeparately() {
        UUID owner = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                UUID.randomUUID(), spot, owner, "ACTIVE", NOW));
        service.handleParkingSpotCreated(new ParkingSpotCreatedEvent(
                UUID.randomUUID(), spot, owner, "ACTIVE", NOW));
        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(10);
        assertThat(transactions.all).hasSize(2);
    }


    @Test
    void availableVerificationAwardsOwnerTwentyAndVerifierFive() {
        UUID owner = UUID.randomUUID();
        UUID verifier = UUID.randomUUID();
        ParkingSpotVerifiedEvent event = new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, verifier, "AVAILABLE", NOW);

        service.handleParkingSpotVerified(event);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(20);
        assertThat(progress.byUser.get(verifier).totalPoints()).isEqualTo(5);
    }

    @Test
    void claimAwardsOwnerThirtyAndClaimerTen() {
        UUID owner = UUID.randomUUID();
        UUID claimer = UUID.randomUUID();
        ParkingSpotClaimedEvent event = new ParkingSpotClaimedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, claimer, NOW);

        service.handleParkingSpotClaimed(event);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(30);
        assertThat(progress.byUser.get(claimer).totalPoints()).isEqualTo(10);
    }

    @Test
    void illegalRiskCommunityVerificationDoesNotPenalizeOwnerOrReporter() {
        UUID owner = UUID.randomUUID();
        UUID reporter = UUID.randomUUID();

        service.handleParkingSpotVerified(new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, reporter, "ILLEGAL_OR_RISKY", NOW));

        assertThat(progress.byUser).doesNotContainKeys(owner, reporter);
        assertThat(transactions.all).isEmpty();
        assertThat(outbox.eventsOfType("PointsDeducted")).isEmpty();
    }

    @Test
    void moderatorRejectionDeductsOwnerPointsOnceWhenOwnerKnown() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotClaimed(
                new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW));

        ParkingSpotRejectedByModeratorEvent event = new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW);
        service.handleParkingSpotRejectedByModerator(event);
        service.handleParkingSpotRejectedByModerator(event); // redelivery — inbox no-op

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(5); // 30 - 25, applied once
    }

    @Test
    void moderatorRejectionWithoutOwnerAppliesNoPenalty() {
        ParkingSpotRejectedByModeratorEvent event = new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), null, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW);

        service.handleParkingSpotRejectedByModerator(event);

        assertThat(transactions.all).isEmpty();
    }

    @Test
    void crossingThresholdEmitsUserLevelChangedEvent() {
        UUID owner = UUID.randomUUID();
        // Four claims => owner 4 x 30 = 120 points => level 2.
        for (int i = 0; i < 4; i++) {
            service.handleParkingSpotClaimed(
                    new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW));
        }

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(120);
        assertThat(progress.byUser.get(owner).currentLevel()).isEqualTo(2);
        List<GamificationEvent> levelChanges = outbox.eventsOfType("UserLevelChanged");
        assertThat(levelChanges).hasSize(1);
        assertThat(((UserLevelChangedEvent) levelChanges.get(0)).newLevel()).isEqualTo(2);
    }

    @Test
    void pointsAndLevelEventsCarryTheProgressVersionOfTheirChange() {
        UUID owner = UUID.randomUUID();
        for (int i = 0; i < 4; i++) {
            service.handleParkingSpotClaimed(
                    new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW));
        }

        List<Long> versions = outbox.eventsOfType("PointsEarned").stream()
                .map(PointsEarnedEvent.class::cast)
                .filter(event -> event.userId().equals(owner))
                .map(PointsEarnedEvent::aggregateVersion)
                .toList();
        assertThat(versions).containsExactly(0L, 1L, 2L, 3L);
        // The fourth claim (90 -> 120) crossed into level 2: same change, same version.
        UserLevelChangedEvent levelChange = (UserLevelChangedEvent) outbox.eventsOfType("UserLevelChanged").get(0);
        assertThat(levelChange.aggregateVersion()).isEqualTo(3L);
    }

    @Test
    void trustEventsCarryTheTrustScoreVersionOfTheirChange() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW)); // 100 -> 90
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW)); // +1 -> 91

        assertThat(outbox.eventsOfType("TrustScoreUpdated").stream()
                .map(event -> ((TrustScoreUpdatedEvent) event).aggregateVersion())
                .toList()).containsExactly(0L, 1L);
    }

    @Test
    void accessPolicyForUnknownUserReflectsLevelOne() {
        AccessPolicy policy = service.getAccessPolicy(UUID.randomUUID());

        assertThat(policy.currentLevel()).isEqualTo(1);
        assertThat(policy.searchRadiusMeters()).isEqualTo(300);
        assertThat(policy.resultLimit()).isEqualTo(3);
        assertThat(policy.dailyViewLimit()).isEqualTo(20);
        assertThat(policy.verifiedSpotPriority()).isFalse();
        assertThat(policy.notificationPriority()).isFalse();
    }

    @Test
    void accessPolicyReflectsHigherLevelRule() {
        UUID user = UUID.randomUUID();
        progress.save(new UserLevelProgress(user, 800, 4, NOW, NOW, 0L));

        AccessPolicy policy = service.getAccessPolicy(user);

        assertThat(policy.currentLevel()).isEqualTo(4);
        assertThat(policy.searchRadiusMeters()).isEqualTo(1500);
        assertThat(policy.resultLimit()).isEqualTo(15);
        assertThat(policy.verifiedSpotPriority()).isTrue();
    }

    @Test
    void moderatorRejectionReducesOwnerTrustAndEmitsEvent() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW));

        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(90); // 100 - 10
        List<GamificationEvent> updates = outbox.eventsOfType("TrustScoreUpdated");
        assertThat(updates).hasSize(1);
        TrustScoreUpdatedEvent update = (TrustScoreUpdatedEvent) updates.get(0);
        assertThat(update.previousScore()).isEqualTo(100);
        assertThat(update.newScore()).isEqualTo(90);
        assertThat(update.reason()).isEqualTo(TrustRuleKeys.SPOT_REJECTED_OWNER);
    }

    @Test
    void trustGainClampedAtMaxEmitsNoEvent() {
        UUID owner = UUID.randomUUID();
        // Default score is already 100, so a +1 claim gain is fully absorbed by the clamp.
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW));

        assertThat(trustScores.byUser).doesNotContainKey(owner);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).isEmpty();
    }

    @Test
    void trustRecoversAfterLoss() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW)); // 100 -> 90
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW)); // +1 -> 91

        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(91);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(2);
    }

    @Test
    void moderationReduceTrustAppliesAdminPenaltyOnce() {
        UUID target = UUID.randomUUID();
        ModerationCaseResolvedEvent event = new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "USER", target, "REDUCE_TRUST",
                "ABUSE_REPORT", UUID.randomUUID(), NOW);

        service.handleModerationCaseResolved(event);
        service.handleModerationCaseResolved(event); // redelivery — inbox no-op

        assertThat(trustScores.byUser.get(target).score()).isEqualTo(85); // 100 - 15
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    @Test
    void moderationDeductPointsAppliesReasonMappedPenalty() {
        UUID target = UUID.randomUUID();
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(
                UUID.randomUUID(), UUID.randomUUID(), target, UUID.randomUUID(), NOW)); // owner +30

        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "USER", target, "DEDUCT_POINTS",
                "SPAM_BEHAVIOR", UUID.randomUUID(), NOW)); // PENALTY_SPAM = 15

        assertThat(progress.byUser.get(target).totalPoints()).isEqualTo(15); // 30 - 15
    }

    @Test
    void moderationCaseForSpotTargetIsIgnored() {
        UUID target = UUID.randomUUID();
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "PARKING_SPOT", target, "REDUCE_TRUST",
                "FAKE_PHOTO", UUID.randomUUID(), NOW));

        assertThat(trustScores.byUser).isEmpty();
        assertThat(transactions.all).isEmpty();
    }

    @Test
    void penaltyBelowAReachedThresholdPublishesTheDecreaseAsALevelChange() {
        UUID owner = UUID.randomUUID();
        for (int i = 0; i < 4; i++) {
            service.handleParkingSpotClaimed(
                    new ParkingSpotClaimedEvent(UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), NOW));
        }
        outbox.events.clear();

        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW)); // 120 - 25 = 95, below the level-2 threshold

        assertThat(progress.byUser.get(owner).currentLevel()).isEqualTo(1);
        // Projections (user-service profile) follow the level down; consumers tell the direction apart.
        List<GamificationEvent> changes = outbox.eventsOfType("UserLevelChanged");
        assertThat(changes).hasSize(1);
        UserLevelChangedEvent decrease = (UserLevelChangedEvent) changes.get(0);
        assertThat(decrease.previousLevel()).isEqualTo(2);
        assertThat(decrease.newLevel()).isEqualTo(1);
        assertThat(decrease.totalPoints()).isEqualTo(95);
        assertThat(decrease.aggregateVersion()).isEqualTo(4L);
    }

    @Test
    void penaltyLargerThanTheBalanceRecordsAndAnnouncesTheAppliedAmount() {
        UUID owner = UUID.randomUUID();
        service.handleParkingSpotActivated(new ParkingSpotActivatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, NOW)); // +5

        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW)); // rule says 25, only 5 left

        assertThat(progress.byUser.get(owner).totalPoints()).isZero();
        PointTransaction deduction = transactions.all.get(1);
        assertThat(deduction.points()).isEqualTo(5);
        PointsDeductedEvent deducted = (PointsDeductedEvent) outbox.eventsOfType("PointsDeducted").get(0);
        assertThat(deducted.points()).isEqualTo(5);
        assertThat(deducted.totalPoints()).isZero();
    }

    @Test
    void penaltyOnAnEmptyBalanceIsRecordedButNotAnnounced() {
        UUID owner = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent rejection = new ParkingSpotRejectedByModeratorEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), UUID.randomUUID(),
                "ILLEGAL_OR_RISKY", NOW);

        service.handleParkingSpotRejectedByModerator(rejection);

        assertThat(progress.byUser.get(owner).totalPoints()).isZero();
        assertThat(transactions.all).singleElement()
                .satisfies(transaction -> assertThat(transaction.points()).isZero());
        assertThat(outbox.eventsOfType("PointsDeducted")).isEmpty();
    }

    // --- Rejection penalty: one per spot, only for a rejection parking-service applied -----

    private static final Instant DECIDED = NOW.minusSeconds(60);

    private ParkingSpotRejectedByModeratorEvent moderatorRejection(UUID spot, UUID owner, Instant at) {
        return new ParkingSpotRejectedByModeratorEvent(UUID.randomUUID(), spot, owner, UUID.randomUUID(),
                UUID.randomUUID(), "ILLEGAL_OR_RISKY", at);
    }

    private ParkingSpotRejectionAppliedEvent applied(UUID spot, UUID owner, String source, Instant at) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot, owner, source,
                "MANUAL_MODERATOR_REJECTION", null, at);
    }

    /** Another spot's applied rejection: from {@code at} on, parking-service publishes the event. */
    private void producerSeenAt(Instant at) {
        service.handleParkingSpotRejectionApplied(applied(UUID.randomUUID(), UUID.randomUUID(), "AI", at));
    }

    private UUID ownerWithPoints(long points) {
        UUID owner = UUID.randomUUID();
        progress.save(new UserLevelProgress(owner, points, 1, NOW, NOW, null));
        return owner;
    }

    private void assertPenalisedOnce(UUID owner, long pointsLeft) {
        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(pointsLeft);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(90);
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(owner)).hasSize(1);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    private void assertNotPenalised(UUID owner, long points) {
        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(points);
        assertThat(trustScores.byUser).doesNotContainKey(owner);
        assertThat(transactions.all).filteredOn(t -> owner.equals(t.userId())).isEmpty();
    }

    @Test
    void moderatorRejectionAloneIsPenalisedAtOnceWhileNoAppliedRejectionWasSeen() {
        UUID owner = ownerWithPoints(60);

        service.handleParkingSpotRejectedByModerator(moderatorRejection(UUID.randomUUID(), owner, DECIDED));

        assertPenalisedOnce(owner, 35);
    }

    @Test
    void appliedRejectionAfterALegacyPenaltyTakesNothingMore() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));

        assertPenalisedOnce(owner, 35);
    }

    @Test
    void onceTheProducerIsSeenTheModeratorDecisionWaitsForTheAppliedRejection() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        assertNotPenalised(owner, 60);

        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));
        assertPenalisedOnce(owner, 35);
    }

    @Test
    void appliedRejectionBeforeTheModeratorDecisionIsPenalisedOnceWhenTheDecisionArrives() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));
        assertNotPenalised(owner, 60);

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        assertPenalisedOnce(owner, 35);
    }

    /**
     * notification-service folds a penalty into the notice of the decision it names, which is the applied
     * rejection's {@code eventId} (D-B8). A penalty that names anything else becomes a second notice.
     */
    @ParameterizedTest(name = "applied rejection first: {0}")
    @ValueSource(booleans = {true, false})
    void thePenaltyNamesTheAppliedRejectionWhicheverEventComesFirstAndOnRedelivery(boolean appliedFirst) {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent decision = moderatorRejection(spot, owner, DECIDED);
        ParkingSpotRejectionAppliedEvent rejection = applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1));
        List<Runnable> events = appliedFirst
                ? List.of(() -> service.handleParkingSpotRejectionApplied(rejection),
                        () -> service.handleParkingSpotRejectedByModerator(decision))
                : List.of(() -> service.handleParkingSpotRejectedByModerator(decision),
                        () -> service.handleParkingSpotRejectionApplied(rejection));

        events.get(0).run();
        assertNotPenalised(owner, 60);
        events.get(0).run(); // redelivered before the other event
        inbox.expireAll();
        events.get(0).run();
        events.get(1).run();
        inbox.expireAll();
        events.forEach(Runnable::run);

        assertPenalisedOnce(owner, 35);
        assertThat(outbox.events).extracting(GamificationApplicationServiceTest::relatedEventId)
                .containsExactly(rejection.eventId(), rejection.eventId()); // points and trust, one decision
    }

    @Test
    void appliedRejectionWithoutAnOwnerNamingDecisionPenalisesNobody() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, null, DECIDED)); // queue or report case
        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));

        assertNotPenalised(owner, 60);
    }

    @Test
    void aiRejectionPenalisesNobodyAndALaterIgnoredModeratorDecisionNeither() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectionApplied(applied(spot, owner, "AI", DECIDED));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED.plusSeconds(60)));

        assertNotPenalised(owner, 60);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).isEmpty();
    }

    @Test
    void ignoredModeratorDecisionCostsNothingOnceTheProducerIsSeen() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);

        service.handleParkingSpotRejectedByModerator(moderatorRejection(UUID.randomUUID(), owner, DECIDED));

        assertNotPenalised(owner, 60);
        assertThat(outbox.eventsOfType("PointsDeducted")).isEmpty();
    }

    @Test
    void decisionMadeBeforeTheProducerWasSeenIsStillPenalisedAtOnce() {
        producerSeenAt(DECIDED.plusSeconds(10));
        UUID owner = ownerWithPoints(60);

        service.handleParkingSpotRejectedByModerator(moderatorRejection(UUID.randomUUID(), owner, DECIDED));

        assertPenalisedOnce(owner, 35);
    }

    @Test
    void twoOwnerNamingDecisionsOnOneSpotArePenalisedOnce() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED.plusSeconds(5)));

        assertPenalisedOnce(owner, 35);
    }

    @Test
    void redeliveriesAfterTheInboxExpiredTakeNothingMore() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent decision = moderatorRejection(spot, owner, DECIDED);
        ParkingSpotRejectionAppliedEvent rejection = applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1));
        service.handleParkingSpotRejectedByModerator(decision);
        service.handleParkingSpotRejectionApplied(rejection);

        service.handleParkingSpotRejectedByModerator(decision);
        service.handleParkingSpotRejectionApplied(rejection);
        inbox.expireAll();
        service.handleParkingSpotRejectedByModerator(decision);
        service.handleParkingSpotRejectionApplied(rejection);

        assertPenalisedOnce(owner, 35);
    }

    @Test
    void penaltyTakenBeforeThisReleaseIsNotRepeatedByALateRedelivery() {
        UUID owner = ownerWithPoints(35);
        UUID spot = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent decision = moderatorRejection(spot, owner, DECIDED);
        // The earlier image keyed the ledger row by the moderator's event id and kept no spot row.
        transactions.save(PointTransaction.record(owner, decision.eventId() + ":PARKING_REJECTED_OWNER",
                PointSourceType.PENALTY_ILLEGAL_RISK, com.parkio.gamification.domain.PointDirection.DEDUCTED,
                25, decision.eventId(), spot, DECIDED));

        service.handleParkingSpotRejectedByModerator(decision); // inbox row already expired

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(35);
        assertThat(transactions.all).hasSize(1);
        assertThat(trustScores.byUser).doesNotContainKey(owner);
    }

    @Test
    void erasedOwnerIsNeitherRecordedNorPenalised() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        erased.add(owner);

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));

        assertNotPenalised(owner, 60);
        assertThat(spotRejections.bySpot.values()).noneMatch(rejection -> owner.equals(rejection.ownerUserId()));
    }

    @Test
    void bothHandlersTakeTheOwnerFenceBeforeTheSpotRowLikeErasureDoes() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        lockOrder.clear();
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        assertThat(lockOrder).first().isEqualTo("fence");
        assertThat(lockOrder).contains("row");

        lockOrder.clear();
        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));
        assertThat(lockOrder).first().isEqualTo("fence");
        assertThat(lockOrder).contains("row");
        assertPenalisedOnce(owner, 35);
    }

    // --- Trust changes are idempotent beyond the inbox window ------------

    @Test
    void redeliveredAdminTrustPenaltyAfterTheInboxExpiredTakesNothingMore() {
        UUID target = UUID.randomUUID();
        ModerationCaseResolvedEvent event = new ModerationCaseResolvedEvent(
                UUID.randomUUID(), UUID.randomUUID(), "USER", target, "REDUCE_TRUST",
                "ABUSE_REPORT", UUID.randomUUID(), NOW);
        service.handleModerationCaseResolved(event);

        inbox.expireAll();
        service.handleModerationCaseResolved(event);

        assertThat(trustScores.byUser.get(target).score()).isEqualTo(85);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    @Test
    void redeliveredVerificationAfterTheInboxExpiredGivesNoSecondTrustGain() {
        UUID owner = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 50, NOW, NOW, null));
        ParkingSpotVerifiedEvent event = new ParkingSpotVerifiedEvent(
                UUID.randomUUID(), UUID.randomUUID(), owner, UUID.randomUUID(), "AVAILABLE", NOW);
        service.handleParkingSpotVerified(event);

        inbox.expireAll();
        service.handleParkingSpotVerified(event);

        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(52);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    // --- A point change writes no unread contribution snapshot -----------

    @Test
    void aPointChangeAppendsNoContributionScoreEvent() {
        service.handleParkingSpotActivated(new ParkingSpotActivatedEvent(
                UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), NOW));

        assertThat(outbox.eventsOfType("PointsEarned")).hasSize(1);
        assertThat(outbox.eventsOfType("ContributionScoreUpdated")).isEmpty();
    }

    @Test
    void everyTrustChangeIsRecordedWithTheDeltaActuallyApplied() {
        UUID owner = UUID.randomUUID();
        UUID claim = UUID.randomUUID();
        // At 100 the +1 claim gain is absorbed by the clamp: recorded with delta 0, no event.
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(claim, UUID.randomUUID(), owner,
                UUID.randomUUID(), NOW));

        assertThat(trustAdjustments.all).singleElement().satisfies(adjustment -> {
            assertThat(adjustment.userId()).isEqualTo(owner);
            assertThat(adjustment.idempotencyKey()).isEqualTo(claim + ":TRUST_SPOT_CLAIMED_OWNER");
            assertThat(adjustment.ruleKey()).isEqualTo(TrustRuleKeys.SPOT_CLAIMED_OWNER);
            assertThat(adjustment.deltaApplied()).isZero();
            assertThat(adjustment.relatedEventId()).isEqualTo(claim);
        });
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).isEmpty();
    }

    // --- An accepted appeal gives back what the decision took --------------

    private ModerationDecisionReversedEvent reversal(UUID caseId, UUID user, String targetType, UUID targetId,
                                                     String action) {
        return reversal(caseId, user, targetType, targetId, action, "FAKE_PHOTO", NOW.minusSeconds(30));
    }

    /** A reversal of a decision taken at {@code decidedAt} for {@code reason} (C16 payload). */
    private ModerationDecisionReversedEvent reversal(UUID caseId, UUID user, String targetType, UUID targetId,
                                                     String action, String reason, Instant decidedAt) {
        return new ModerationDecisionReversedEvent(UUID.randomUUID(), UUID.randomUUID(), caseId, user,
                targetType, targetId, action, NOW, reason, decidedAt);
    }

    private PointTransaction onlyRefund(UUID user) {
        List<PointTransaction> refunds = transactions.all.stream()
                .filter(t -> t.userId().equals(user) && t.isRefund()).toList();
        assertThat(refunds).hasSize(1);
        return refunds.get(0);
    }

    @Test
    void acceptedAppealOfASpotRejectionGivesBackPointsAndTrustOnceAsNewRows() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        UUID caseId = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        assertPenalisedOnce(owner, 35);
        PointTransaction penalty = transactions.all.get(0);
        outbox.events.clear();

        ModerationDecisionReversedEvent accepted = reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT");
        service.handleModerationDecisionReversed(accepted);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(60);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(100);
        PointTransaction refund = onlyRefund(owner);
        assertThat(refund.sourceType()).isEqualTo(PointSourceType.PENALTY_ILLEGAL_RISK);
        assertThat(refund.direction()).isEqualTo(PointDirection.EARNED);
        assertThat(refund.points()).isEqualTo(25);
        assertThat(refund.reversesTransactionId()).isEqualTo(penalty.id());
        assertThat(refund.relatedCaseId()).isEqualTo(caseId);
        assertThat(refund.relatedSpotId()).isEqualTo(spot);
        assertThat(transactions.all.get(0)).isSameAs(penalty); // the penalty row is never edited
        PointsEarnedEvent earned = (PointsEarnedEvent) outbox.eventsOfType("PointsEarned").get(0);
        assertThat(earned.relatedEventId()).isEqualTo(accepted.eventId());
        assertThat(earned.sourceType()).isEqualTo(PointSourceType.PENALTY_ILLEGAL_RISK);
        TrustScoreUpdatedEvent trust = (TrustScoreUpdatedEvent) outbox.eventsOfType("TrustScoreUpdated").get(0);
        assertThat(trust.relatedEventId()).isEqualTo(accepted.eventId());
        assertThat(trust.newScore()).isEqualTo(100);

        // Redelivered, redelivered after the inbox expired, and a second reversal of the same case.
        service.handleModerationDecisionReversed(accepted);
        inbox.expireAll();
        service.handleModerationDecisionReversed(accepted);
        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(60);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(100);
        assertThat(transactions.all).hasSize(2);
        assertThat(outbox.eventsOfType("PointsEarned")).hasSize(1);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    @Test
    void refundGivesBackTheAmountThePenaltyActuallyTook() {
        UUID owner = ownerWithPoints(5);
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 4, NOW, NOW, null));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED)); // 5 -> 0, 4 -> 0

        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(5);
        assertThat(onlyRefund(owner).points()).isEqualTo(5);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(4);
    }

    @Test
    void appealOfASpotRejectionOlderThanTheTrustLedgerGivesBackTheRuleAmountUpTo100() {
        UUID owner = ownerWithPoints(35);
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 95, NOW, NOW, null));
        // Written by the previous image: a penalty row, no trust ledger entry.
        transactions.save(PointTransaction.record(owner, "spot:" + spot + ":PARKING_REJECTED_OWNER",
                PointSourceType.PENALTY_ILLEGAL_RISK, PointDirection.DEDUCTED, 25, UUID.randomUUID(), spot, DECIDED));
        UUID caseId = UUID.randomUUID();

        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "MARK_RISKY"));
        inbox.expireAll();
        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "MARK_RISKY"));

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(60);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(100); // 95 + 10, clamped
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    @Test
    void appealOfASpotRejectionThatCostNothingGivesNothing() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 80, NOW, NOW, null));

        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(60);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(80);
        assertThat(transactions.all).isEmpty();
        assertThat(trustAdjustments.all).isEmpty();
    }

    @Test
    void acceptedAppealOfAPointsDeductionGivesBackTheRowRecordedForTheCase() {
        UUID target = ownerWithPoints(40);
        UUID caseId = UUID.randomUUID();
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseId, "USER", target, "DEDUCT_POINTS", "FAKE_PHOTO", UUID.randomUUID(), NOW));
        assertThat(progress.byUser.get(target).totalPoints()).isEqualTo(15);
        assertThat(transactions.all.get(0).relatedCaseId()).isEqualTo(caseId);

        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "DEDUCT_POINTS"));
        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "DEDUCT_POINTS"));

        assertThat(progress.byUser.get(target).totalPoints()).isEqualTo(40);
        PointTransaction refund = onlyRefund(target);
        assertThat(refund.sourceType()).isEqualTo(PointSourceType.PENALTY_FAKE);
        assertThat(refund.direction()).isEqualTo(PointDirection.EARNED);
        assertThat(refund.points()).isEqualTo(25);
    }

    /**
     * moderation-service names the erasure sentinel where a decision's or an appeal's user was erased (D-P7): nobody
     * is behind it, so nothing is taken from it, given back to it or recorded for it.
     */
    @Test
    void moderationEventsNamingTheErasureSentinelTakeAndGiveBackNothing() {
        UUID sentinel = AccountErasureHandler.ERASED_USER_SENTINEL;
        UUID caseId = UUID.randomUUID();

        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseId, "USER", sentinel, "DEDUCT_POINTS", "FAKE_PHOTO", UUID.randomUUID(), NOW));
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(UUID.randomUUID(), UUID.randomUUID(),
                "USER", sentinel, "REDUCE_TRUST", "FAKE_PHOTO", UUID.randomUUID(), NOW));
        // Decided before the ledger: a reversal for a live user gives the rule's amount back.
        service.handleModerationDecisionReversed(reversal(caseId, sentinel, "USER", sentinel, "DEDUCT_POINTS",
                "FAKE_PHOTO", LEDGER_START.minusSeconds(60)));
        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), sentinel, "PARKING_SPOT",
                UUID.randomUUID(), "REJECT"));

        assertThat(transactions.all).isEmpty();
        assertThat(trustAdjustments.all).isEmpty();
        assertThat(progress.byUser).doesNotContainKey(sentinel);
        assertThat(trustScores.byUser).doesNotContainKey(sentinel);
        assertThat(reversalMarks.appeals).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void appealOfADeductionDecidedBeforeTheLedgerGivesBackTheRuleAmountOfTheReasonOnce() {
        UUID target = ownerWithPoints(15);
        transactions.save(PointTransaction.record(target, UUID.randomUUID() + ":PENALTY_FAKE",
                PointSourceType.PENALTY_FAKE, PointDirection.DEDUCTED, 25, UUID.randomUUID(), null, DECIDED));
        UUID caseId = UUID.randomUUID();
        ModerationDecisionReversedEvent accepted = reversal(caseId, target, "USER", target, "DEDUCT_POINTS",
                "FAKE_PHOTO", LEDGER_START.minusSeconds(60));

        service.handleModerationDecisionReversed(accepted);
        inbox.expireAll();
        service.handleModerationDecisionReversed(accepted);
        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "DEDUCT_POINTS",
                "FAKE_PHOTO", LEDGER_START.minusSeconds(60)));

        assertThat(progress.byUser.get(target).totalPoints()).isEqualTo(40);
        PointTransaction refund = onlyRefund(target);
        assertThat(refund.sourceType()).isEqualTo(PointSourceType.PENALTY_FAKE);
        assertThat(refund.points()).isEqualTo(25);
        assertThat(refund.relatedCaseId()).isEqualTo(caseId);
        PointsEarnedEvent earned = (PointsEarnedEvent) outbox.eventsOfType("PointsEarned").get(0);
        assertThat(earned.refund()).isTrue();
        assertThat(earned.relatedEventId()).isEqualTo(accepted.eventId());
    }

    @Test
    void appealOfAnOldDeductionWithoutTheCaseFieldsGivesNothing() {
        UUID target = ownerWithPoints(15);

        service.handleModerationDecisionReversed(new ModerationDecisionReversedEvent(UUID.randomUUID(),
                UUID.randomUUID(), UUID.randomUUID(), target, "USER", target, "DEDUCT_POINTS", NOW));

        assertThat(progress.byUser.get(target).totalPoints()).isEqualTo(15);
        assertThat(transactions.all).isEmpty();
    }

    @Test
    void appealOfATrustPenaltyNotHandledYetGivesNothingAndThePenaltyTakesNothing() {
        UUID target = UUID.randomUUID();
        trustScores.save(new TrustScore(target, 95, NOW, NOW, null));
        UUID caseId = UUID.randomUUID();

        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "REDUCE_TRUST"));
        assertThat(trustScores.byUser.get(target).score()).isEqualTo(95); // not 100: nothing was taken yet
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseId, "USER", target, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), NOW));

        assertThat(trustScores.byUser.get(target).score()).isEqualTo(95);
        assertThat(trustAdjustments.all).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void acceptedAppealOfATrustPenaltyGivesBackTheRecordedDelta() {
        UUID target = UUID.randomUUID();
        trustScores.save(new TrustScore(target, 10, NOW, NOW, null));
        UUID caseId = UUID.randomUUID();
        service.handleModerationCaseResolved(new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseId, "USER", target, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), NOW));
        assertThat(trustScores.byUser.get(target).score()).isZero(); // took 10, not 15

        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "REDUCE_TRUST"));
        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "REDUCE_TRUST"));

        assertThat(trustScores.byUser.get(target).score()).isEqualTo(10);
        assertThat(trustAdjustments.all).hasSize(2);
        assertThat(trustAdjustments.all.get(1).deltaApplied()).isEqualTo(10);
        assertThat(trustAdjustments.all.get(1).reversesAdjustmentId()).isEqualTo(trustAdjustments.all.get(0).id());
    }

    @Test
    void appealOfATrustPenaltyOlderThanTheLedgerGivesBackTheRuleAmountOnce() {
        UUID target = UUID.randomUUID();
        trustScores.save(new TrustScore(target, 70, NOW, NOW, null));
        UUID caseId = UUID.randomUUID();

        Instant decided = LEDGER_START.minusSeconds(3600);
        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "REDUCE_TRUST",
                "ABUSE_REPORT", decided));
        inbox.expireAll();
        service.handleModerationDecisionReversed(reversal(caseId, target, "USER", target, "REDUCE_TRUST",
                "ABUSE_REPORT", decided));

        assertThat(trustScores.byUser.get(target).score()).isEqualTo(85);
        assertThat(outbox.eventsOfType("TrustScoreUpdated")).hasSize(1);
    }

    @Test
    void acceptedAppealOfASuspensionChangesNoPointsOrTrust() {
        UUID target = ownerWithPoints(20);

        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), target, "USER", target,
                "SUSPEND_USER"));

        assertThat(progress.byUser.get(target).totalPoints()).isEqualTo(20);
        assertThat(transactions.all).isEmpty();
        assertThat(trustAdjustments.all).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void erasedAppellantGetsNothingWritten() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        erased.add(owner);

        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(transactions.all).noneMatch(PointTransaction::isRefund);
        assertThat(trustAdjustments.all).noneMatch(TrustAdjustment::isRefund);
    }

    @Test
    void pointsHistoryMarksRefundEntries() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT"));

        com.parkio.gamification.presentation.dto.PointsResponse response =
                com.parkio.gamification.presentation.dto.PointsResponse.of(progress.byUser.get(owner),
                        transactions.all);

        assertThat(response.recentTransactions())
                .extracting(com.parkio.gamification.presentation.dto.PointsResponse.Entry::refund)
                .containsExactly(false, true);
        assertThat(response.recentTransactions().get(1).sourceType()).isEqualTo("PENALTY_ILLEGAL_RISK");
        assertThat(response.recentTransactions().get(1).direction()).isEqualTo("EARNED");
    }

    // --- A mistaken claim taken back --------------------------------------

    private ParkingSpotClaimUndoneEvent undo(UUID spot, UUID owner, UUID claimer) {
        return new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot, owner, claimer, NOW.minusSeconds(60), NOW);
    }

    @Test
    void claimUndoReversesTheClaimRewardsOnce() {
        UUID owner = ownerWithPoints(100);
        UUID claimer = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 50, NOW, NOW, null));
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, claimer, NOW));
        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(130);
        assertThat(progress.byUser.get(owner).currentLevel()).isEqualTo(2);
        outbox.events.clear();

        ParkingSpotClaimUndoneEvent undone = undo(spot, owner, claimer);
        service.handleParkingSpotClaimUndone(undone);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(100);
        assertThat(progress.byUser.get(owner).currentLevel()).isEqualTo(2);
        assertThat(progress.byUser.get(claimer).totalPoints()).isZero();
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(50);
        assertThat(onlyRefund(owner).sourceType()).isEqualTo(PointSourceType.PARKING_CLAIMED);
        assertThat(onlyRefund(owner).direction()).isEqualTo(PointDirection.DEDUCTED);
        assertThat(onlyRefund(claimer).points()).isEqualTo(10);
        assertThat(outbox.eventsOfType("PointsDeducted")).hasSize(2)
                .allSatisfy(event -> assertThat(((PointsDeductedEvent) event).relatedEventId())
                        .isEqualTo(undone.eventId()));

        service.handleParkingSpotClaimUndone(undone);
        inbox.expireAll();
        service.handleParkingSpotClaimUndone(undone);

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(100);
        assertThat(progress.byUser.get(claimer).totalPoints()).isZero();
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(50);
        assertThat(outbox.eventsOfType("PointsDeducted")).hasSize(2);
    }

    @Test
    void claimUndoClaimAgainByAnotherDriverAndUndoAgainLeavesTheRightTotals() {
        UUID owner = ownerWithPoints(0);
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 50, NOW, NOW, null));

        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, first, NOW));
        ParkingSpotClaimUndoneEvent firstUndo = undo(spot, owner, first);
        service.handleParkingSpotClaimUndone(firstUndo);
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, second, NOW));

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(30);
        assertThat(progress.byUser.get(first).totalPoints()).isZero();
        assertThat(progress.byUser.get(second).totalPoints()).isEqualTo(10);
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(51);

        // The first undo redelivered after its inbox row expired must not take back the second claim.
        inbox.expireAll();
        service.handleParkingSpotClaimUndone(firstUndo);
        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(30);
        assertThat(progress.byUser.get(second).totalPoints()).isEqualTo(10);

        ParkingSpotClaimUndoneEvent secondUndo = undo(spot, owner, second);
        service.handleParkingSpotClaimUndone(secondUndo);
        service.handleParkingSpotClaimUndone(secondUndo);
        inbox.expireAll();
        service.handleParkingSpotClaimUndone(secondUndo);
        service.handleParkingSpotClaimUndone(firstUndo);

        assertThat(progress.byUser.get(owner).totalPoints()).isZero();
        assertThat(progress.byUser.get(first).totalPoints()).isZero();
        assertThat(progress.byUser.get(second).totalPoints()).isZero();
        assertThat(trustScores.byUser.get(owner).score()).isEqualTo(50);
        assertThat(transactions.all.stream().filter(PointTransaction::isRefund)).hasSize(4);
        assertThat(trustAdjustments.all.stream().filter(TrustAdjustment::isRefund)).hasSize(2);
    }

    @Test
    void claimUndoWithoutRecordedClaimRewardsChangesNothing() {
        UUID owner = ownerWithPoints(30);

        service.handleParkingSpotClaimUndone(undo(UUID.randomUUID(), owner, UUID.randomUUID()));

        assertThat(progress.byUser.get(owner).totalPoints()).isEqualTo(30);
        assertThat(transactions.all).isEmpty();
        assertThat(outbox.events).isEmpty();
    }

    // --- Order independence: a reversal handled before what it reverses ---------

    private record Totals(long points, Integer trust) { }

    private Totals totals(UUID user) {
        UserLevelProgress p = progress.byUser.get(user);
        TrustScore t = trustScores.byUser.get(user);
        return new Totals(p == null ? 0 : p.totalPoints(), t == null ? null : t.score());
    }

    private Integer trustOrDefault(UUID user) {
        TrustScore t = trustScores.byUser.get(user);
        return t == null ? 100 : t.score();
    }

    /** Spot rejections (keeps the row lock behaviour) and the inbox both forget after their retention. */
    private void forgetInboxAndRejectionRows() {
        inbox.expireAll();
        spotRejections.bySpot.clear();
    }

    @Test
    void spotRejectionPenaltyAndItsReversalEndTheSameInEitherOrderAndOnRedelivery() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        // Order A: decision, applied rejection, then the accepted appeal.
        UUID ownerA = ownerWithPoints(60);
        trustScores.save(new TrustScore(ownerA, 80, NOW, NOW, null));
        UUID spotA = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent decisionA = moderatorRejection(spotA, ownerA, DECIDED);
        ParkingSpotRejectionAppliedEvent appliedA = applied(spotA, ownerA, "MODERATOR", DECIDED.plusSeconds(1));
        ModerationDecisionReversedEvent reversalA = reversal(UUID.randomUUID(), ownerA, "PARKING_SPOT", spotA, "REJECT");
        service.handleParkingSpotRejectedByModerator(decisionA);
        service.handleParkingSpotRejectionApplied(appliedA);
        service.handleModerationDecisionReversed(reversalA);

        // Order B: the accepted appeal first (another topic), then the decision and the applied rejection.
        UUID ownerB = ownerWithPoints(60);
        trustScores.save(new TrustScore(ownerB, 80, NOW, NOW, null));
        UUID spotB = UUID.randomUUID();
        ParkingSpotRejectedByModeratorEvent decisionB = moderatorRejection(spotB, ownerB, DECIDED);
        ParkingSpotRejectionAppliedEvent appliedB = applied(spotB, ownerB, "MODERATOR", DECIDED.plusSeconds(1));
        ModerationDecisionReversedEvent reversalB = reversal(UUID.randomUUID(), ownerB, "PARKING_SPOT", spotB, "REJECT");
        service.handleModerationDecisionReversed(reversalB);
        service.handleParkingSpotRejectionApplied(appliedB);
        service.handleParkingSpotRejectedByModerator(decisionB);

        assertThat(totals(ownerA)).isEqualTo(new Totals(60, 80));
        assertThat(totals(ownerB)).isEqualTo(totals(ownerA));
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(ownerB)).isEmpty();

        // Every event redelivered, also after the inbox and the rejection rows are gone.
        for (int round = 0; round < 2; round++) {
            service.handleModerationDecisionReversed(reversalA);
            service.handleParkingSpotRejectedByModerator(decisionA);
            service.handleParkingSpotRejectionApplied(appliedA);
            service.handleParkingSpotRejectedByModerator(decisionB);
            service.handleParkingSpotRejectionApplied(appliedB);
            service.handleModerationDecisionReversed(reversalB);
            forgetInboxAndRejectionRows();
        }
        assertThat(totals(ownerA)).isEqualTo(new Totals(60, 80));
        assertThat(totals(ownerB)).isEqualTo(new Totals(60, 80));
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(ownerA)).hasSize(2);
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(ownerB)).isEmpty();
    }

    @Test
    void reversalBeforeALegacyModeratorPenaltyTakesNothingEither() {
        // No applied rejection seen yet: the decision alone would charge at once.
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        service.handleModerationDecisionReversed(reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT"));
        ParkingSpotRejectedByModeratorEvent decision = moderatorRejection(spot, owner, DECIDED);
        service.handleParkingSpotRejectedByModerator(decision);
        forgetInboxAndRejectionRows();
        service.handleParkingSpotRejectedByModerator(decision);

        assertNotPenalised(owner, 60);
        assertThat(outbox.events).isEmpty();
    }

    @Test
    void pointsDeductionAndItsReversalEndTheSameInEitherOrderAndOnRedelivery() {
        UUID a = ownerWithPoints(40);
        UUID caseA = UUID.randomUUID();
        ModerationCaseResolvedEvent decisionA = new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseA, "USER", a, "DEDUCT_POINTS", "FAKE_PHOTO", UUID.randomUUID(), NOW);
        ModerationDecisionReversedEvent reversalA = reversal(caseA, a, "USER", a, "DEDUCT_POINTS");
        service.handleModerationCaseResolved(decisionA);
        service.handleModerationDecisionReversed(reversalA);

        UUID b = ownerWithPoints(40);
        UUID caseB = UUID.randomUUID();
        ModerationCaseResolvedEvent decisionB = new ModerationCaseResolvedEvent(
                UUID.randomUUID(), caseB, "USER", b, "DEDUCT_POINTS", "FAKE_PHOTO", UUID.randomUUID(), NOW);
        ModerationDecisionReversedEvent reversalB = reversal(caseB, b, "USER", b, "DEDUCT_POINTS");
        service.handleModerationDecisionReversed(reversalB);
        service.handleModerationCaseResolved(decisionB);

        assertThat(totals(a).points()).isEqualTo(40);
        assertThat(totals(b).points()).isEqualTo(40);
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(b)).isEmpty();

        for (int round = 0; round < 2; round++) {
            service.handleModerationCaseResolved(decisionA);
            service.handleModerationDecisionReversed(reversalA);
            service.handleModerationCaseResolved(decisionB);
            service.handleModerationDecisionReversed(reversalB);
            inbox.expireAll();
        }
        assertThat(totals(a).points()).isEqualTo(40);
        assertThat(totals(b).points()).isEqualTo(40);
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(a)).hasSize(2);
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(b)).isEmpty();
    }

    @Test
    void trustPenaltyAndItsReversalEndTheSameInEitherOrderAndOnRedelivery() {
        for (int start : new int[] {95, 70, 10}) {
            UUID a = UUID.randomUUID();
            trustScores.save(new TrustScore(a, start, NOW, NOW, null));
            UUID caseA = UUID.randomUUID();
            ModerationCaseResolvedEvent decisionA = new ModerationCaseResolvedEvent(
                    UUID.randomUUID(), caseA, "USER", a, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), NOW);
            ModerationDecisionReversedEvent reversalA = reversal(caseA, a, "USER", a, "REDUCE_TRUST");
            service.handleModerationCaseResolved(decisionA);
            service.handleModerationDecisionReversed(reversalA);

            UUID b = UUID.randomUUID();
            trustScores.save(new TrustScore(b, start, NOW, NOW, null));
            UUID caseB = UUID.randomUUID();
            ModerationCaseResolvedEvent decisionB = new ModerationCaseResolvedEvent(
                    UUID.randomUUID(), caseB, "USER", b, "REDUCE_TRUST", "ABUSE_REPORT", UUID.randomUUID(), NOW);
            ModerationDecisionReversedEvent reversalB = reversal(caseB, b, "USER", b, "REDUCE_TRUST");
            service.handleModerationDecisionReversed(reversalB);
            service.handleModerationCaseResolved(decisionB);

            assertThat(trustOrDefault(a)).as("penalty first, from %d", start).isEqualTo(start);
            assertThat(trustOrDefault(b)).as("reversal first, from %d", start).isEqualTo(start);

            for (int round = 0; round < 2; round++) {
                service.handleModerationCaseResolved(decisionA);
                service.handleModerationDecisionReversed(reversalA);
                service.handleModerationCaseResolved(decisionB);
                service.handleModerationDecisionReversed(reversalB);
                inbox.expireAll();
            }
            assertThat(trustOrDefault(a)).as("penalty first redelivered, from %d", start).isEqualTo(start);
            assertThat(trustOrDefault(b)).as("reversal first redelivered, from %d", start).isEqualTo(start);
            assertThat(trustAdjustments.all).filteredOn(adj -> adj.userId().equals(a)).hasSize(2);
            assertThat(trustAdjustments.all).filteredOn(adj -> adj.userId().equals(b)).isEmpty();
        }
    }

    @Test
    void claimAndItsUndoEndTheSameInEitherOrderAndOnRedelivery() {
        Instant claimedAt = NOW.minusSeconds(60);
        UUID ownerA = ownerWithPoints(100);
        UUID claimerA = UUID.randomUUID();
        UUID spotA = UUID.randomUUID();
        trustScores.save(new TrustScore(ownerA, 50, NOW, NOW, null));
        ParkingSpotClaimedEvent claimA = new ParkingSpotClaimedEvent(UUID.randomUUID(), spotA, ownerA, claimerA,
                claimedAt);
        ParkingSpotClaimUndoneEvent undoA = undo(spotA, ownerA, claimerA);
        service.handleParkingSpotClaimed(claimA);
        service.handleParkingSpotClaimUndone(undoA);

        // Order B: the undo first, as after a replay that skipped the claim.
        UUID ownerB = ownerWithPoints(100);
        UUID claimerB = UUID.randomUUID();
        UUID spotB = UUID.randomUUID();
        trustScores.save(new TrustScore(ownerB, 50, NOW, NOW, null));
        ParkingSpotClaimedEvent claimB = new ParkingSpotClaimedEvent(UUID.randomUUID(), spotB, ownerB, claimerB,
                claimedAt);
        ParkingSpotClaimUndoneEvent undoB = undo(spotB, ownerB, claimerB);
        service.handleParkingSpotClaimUndone(undoB);
        service.handleParkingSpotClaimed(claimB);

        assertThat(totals(ownerA)).isEqualTo(new Totals(100, 50));
        assertThat(totals(claimerA).points()).isZero();
        assertThat(totals(ownerB)).isEqualTo(new Totals(100, 50));
        assertThat(totals(claimerB).points()).isZero();
        assertThat(transactions.all).filteredOn(t -> t.userId().equals(ownerB) || t.userId().equals(claimerB))
                .isEmpty();

        for (int round = 0; round < 2; round++) {
            service.handleParkingSpotClaimed(claimA);
            service.handleParkingSpotClaimUndone(undoA);
            service.handleParkingSpotClaimed(claimB);
            service.handleParkingSpotClaimUndone(undoB);
            inbox.expireAll();
        }
        assertThat(totals(ownerA)).isEqualTo(new Totals(100, 50));
        assertThat(totals(claimerA).points()).isZero();
        assertThat(totals(ownerB)).isEqualTo(new Totals(100, 50));
        assertThat(totals(claimerB).points()).isZero();

        // The spot claimed again later by the same driver earns as usual.
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spotB, ownerB, claimerB, NOW));
        assertThat(totals(ownerB)).isEqualTo(new Totals(130, 51));
        assertThat(totals(claimerB).points()).isEqualTo(10);
    }

    @Test
    void anUndoBeforeItsClaimDoesNotCancelAnotherDriversClaim() {
        UUID owner = ownerWithPoints(0);
        UUID spot = UUID.randomUUID();
        UUID first = UUID.randomUUID();
        UUID second = UUID.randomUUID();
        service.handleParkingSpotClaimUndone(undo(spot, owner, first));

        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, second,
                NOW.minusSeconds(60)));

        assertThat(totals(owner).points()).isEqualTo(30);
        assertThat(totals(second).points()).isEqualTo(10);
    }

    @Test
    void aLateUndoOfDriverATouchesNothingOfDriverBsClaim() {
        UUID owner = ownerWithPoints(0);
        UUID spot = UUID.randomUUID();
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 50, NOW, NOW, null));
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, a,
                NOW.minusSeconds(60)));
        ParkingSpotClaimUndoneEvent undoA = undo(spot, owner, a);
        service.handleParkingSpotClaimUndone(undoA);
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, b,
                NOW.minusSeconds(10)));

        // A's undo redelivered after its inbox row expired, and a second (late) undo naming A.
        inbox.expireAll();
        service.handleParkingSpotClaimUndone(undoA);
        service.handleParkingSpotClaimUndone(undo(spot, owner, a));

        assertThat(totals(owner)).isEqualTo(new Totals(30, 51));
        assertThat(totals(a).points()).isZero();
        assertThat(totals(b).points()).isEqualTo(10);
        assertThat(transactions.all.stream().filter(PointTransaction::isRefund)).hasSize(2);
    }

    @Test
    void anUndoOfADriverWithoutARewardRowReversesNothing() {
        UUID owner = ownerWithPoints(0);
        UUID spot = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, b, NOW));

        service.handleParkingSpotClaimUndone(undo(spot, owner, UUID.randomUUID()));
        service.handleParkingSpotClaimUndone(new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot, owner, null,
                NOW, NOW));

        assertThat(totals(owner).points()).isEqualTo(30);
        assertThat(totals(b).points()).isEqualTo(10);
        assertThat(transactions.all).noneMatch(PointTransaction::isRefund);
    }

    @Test
    void everyEventOfARefundOrUndoCarriesTheRefundMarkerAndTheCausingEvent() {
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 80, NOW, NOW, null));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        UUID claimer = UUID.randomUUID();
        UUID claimSpot = UUID.randomUUID();
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), claimSpot, owner, claimer,
                NOW.minusSeconds(60)));
        assertThat(outbox.events).allSatisfy(event -> assertThat(refundFlag(event)).isFalse());
        outbox.events.clear();

        ModerationDecisionReversedEvent accepted = reversal(UUID.randomUUID(), owner, "PARKING_SPOT", spot, "REJECT");
        service.handleModerationDecisionReversed(accepted);
        ParkingSpotClaimUndoneEvent undone = undo(claimSpot, owner, claimer);
        service.handleParkingSpotClaimUndone(undone);

        List<GamificationEvent> marked = outbox.events.stream()
                .filter(event -> !(event instanceof com.parkio.gamification.domain.event.UserLevelChangedEvent))
                .toList();
        // Appeal: owner points and trust. Undo: owner and claimer points, owner trust.
        assertThat(marked).hasSize(5).allSatisfy(event -> assertThat(refundFlag(event)).isTrue());
        assertThat(marked.subList(0, 2)).allSatisfy(event ->
                assertThat(relatedEventId(event)).isEqualTo(accepted.eventId()));
        assertThat(marked.subList(2, 5)).allSatisfy(event ->
                assertThat(relatedEventId(event)).isEqualTo(undone.eventId()));
    }

    private static boolean refundFlag(GamificationEvent event) {
        if (event instanceof PointsEarnedEvent e) {
            return e.refund();
        }
        if (event instanceof PointsDeductedEvent e) {
            return e.refund();
        }
        if (event instanceof TrustScoreUpdatedEvent e) {
            return e.refund();
        }
        return false;
    }

    private static UUID relatedEventId(GamificationEvent event) {
        if (event instanceof PointsEarnedEvent e) {
            return e.relatedEventId();
        }
        if (event instanceof PointsDeductedEvent e) {
            return e.relatedEventId();
        }
        return ((TrustScoreUpdatedEvent) event).relatedEventId();
    }

    // --- C17: only a published spot costs its owner -------------------------

    private ParkingSpotRejectionAppliedEvent applied(UUID spot, UUID owner, Boolean wasPublished) {
        return new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot, owner, "MODERATOR",
                "MANUAL_MODERATOR_REJECTION", null, DECIDED.plusSeconds(1), wasPublished);
    }

    @Test
    void aRejectionBeforePublicationChargesNothingAndALaterPublishedDuplicateNeither() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));

        service.handleParkingSpotRejectionApplied(applied(spot, owner, false));
        service.handleParkingSpotRejectionApplied(applied(spot, owner, true));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));

        assertNotPenalised(owner, 60);
        assertThat(spotRejections.bySpot.get(spot).penalisedAt()).isNotNull();
    }

    @Test
    void aRejectionOfAPublishedSpotOrWithoutTheFieldChargesOnce() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        for (Boolean wasPublished : new Boolean[] {true, null}) {
            UUID owner = ownerWithPoints(60);
            UUID spot = UUID.randomUUID();
            outbox.events.clear();
            service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
            service.handleParkingSpotRejectionApplied(applied(spot, owner, wasPublished));
            service.handleParkingSpotRejectionApplied(applied(spot, owner, wasPublished));

            assertPenalisedOnce(owner, 35);
        }
    }

    /**
     * Review 963 delta A, as a unit test that reproduces the interleaving (a real two-transaction race
     * is not cheap to force): the reversal waits for the spot row lock while the penalty holds it,
     * charges and completes the row. Reading the ledger before the lock saw "no penalty" and then
     * took the completed row for an uncharged rejection: no refund and no mark.
     */
    @Test
    void anAppealWaitingForTheSpotLockWhileThePenaltyIsChargedGivesItBack() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        trustScores.save(new TrustScore(owner, 80, NOW, NOW, null));
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        ParkingSpotRejectionAppliedEvent concurrentPenalty = applied(spot, owner, true);
        spotRejections.whileWaitingForTheLock = () -> service.handleParkingSpotRejectionApplied(concurrentPenalty);
        UUID caseId = UUID.randomUUID();

        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));

        assertThat(totals(owner)).isEqualTo(new Totals(60, 80));
        assertThat(onlyRefund(owner).points()).isEqualTo(25);
        assertThat(reversalMarks.appealReversedForCase(caseId)).isTrue();
    }

    @Test
    void anUndoWithoutAClaimTimeCancelsAtMostOneLaterClaimOfThatClaimer() {
        UUID owner = ownerWithPoints(0);
        UUID claimer = UUID.randomUUID();
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotClaimUndone(new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spot, owner, claimer,
                null, NOW));

        ParkingSpotClaimedEvent first = new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, claimer,
                NOW.minusSeconds(30));
        service.handleParkingSpotClaimed(first);
        service.handleParkingSpotClaimed(new ParkingSpotClaimedEvent(UUID.randomUUID(), spot, owner, claimer, NOW));
        inbox.expireAll();
        service.handleParkingSpotClaimed(first);

        assertThat(totals(owner).points()).isEqualTo(30);
        assertThat(totals(claimer).points()).isEqualTo(10);
    }

    @Test
    void anAppealOfAnUnchargedRejectionIsACleanNoOp() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, DECIDED));
        service.handleParkingSpotRejectionApplied(applied(spot, owner, false));
        UUID caseId = UUID.randomUUID();

        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));
        inbox.expireAll();
        service.handleModerationDecisionReversed(reversal(caseId, owner, "PARKING_SPOT", spot, "REJECT"));

        assertNotPenalised(owner, 60);
        assertThat(reversalMarks.appealReversedForCase(caseId)).isFalse();
        assertThat(reversalMarks.appealReversedForSpot(spot, owner)).isFalse();
        assertThat(outbox.events).isEmpty();
    }

    // --- Who pays for a rejected spot ---------------------------------------

    @Test
    void moderatorRejectionOfAReportOpenedCaseThatNamesTheOwnerCharges() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();

        service.handleParkingSpotRejectedByModerator(new ParkingSpotRejectedByModeratorEvent(UUID.randomUUID(),
                spot, owner, UUID.randomUUID(), UUID.randomUUID(), "FAKE_PHOTO", DECIDED));
        service.handleParkingSpotRejectionApplied(applied(spot, owner, "MODERATOR", DECIDED.plusSeconds(1)));

        assertPenalisedOnce(owner, 35);
    }

    @Test
    void rejectionConfirmedLongAfterThePublishedSpotEndedChargesLikeALiveOneOncePerSpot() {
        producerSeenAt(DECIDED.minusSeconds(3600));
        UUID owner = ownerWithPoints(60);
        UUID spot = UUID.randomUUID();
        Instant decidedDaysLater = NOW.plusSeconds(3 * 24 * 3600);
        ParkingSpotRejectionAppliedEvent afterEnd = new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", true, decidedDaysLater.plusSeconds(1));

        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, decidedDaysLater));
        assertNotPenalised(owner, 60);
        service.handleParkingSpotRejectionApplied(afterEnd);
        assertPenalisedOnce(owner, 35);

        // A second confirmation of the same spot, and redeliveries after the inbox and the spot row expired.
        service.handleParkingSpotRejectionApplied(new ParkingSpotRejectionAppliedEvent(UUID.randomUUID(), spot,
                owner, "MODERATOR", "MANUAL_MODERATOR_REJECTION", true, decidedDaysLater.plusSeconds(5)));
        inbox.expireAll();
        spotRejections.bySpot.clear();
        service.handleParkingSpotRejectionApplied(afterEnd);
        service.handleParkingSpotRejectedByModerator(moderatorRejection(spot, owner, decidedDaysLater));

        assertPenalisedOnce(owner, 35);
    }

    // --- Fakes -----------------------------------------------------------

    private static final class FakeProgressRepository implements UserLevelProgressRepository {
        private final Map<UUID, UserLevelProgress> byUser = new HashMap<>();

        /** Like the JPA adapter: a new row gets version 0 and every later save the next one. */
        @Override
        public UserLevelProgress save(UserLevelProgress p) {
            UserLevelProgress saved = new UserLevelProgress(p.userId(), p.totalPoints(), p.currentLevel(),
                    p.createdAt(), p.updatedAt(), p.version() == null ? 0L : p.version() + 1);
            byUser.put(p.userId(), saved);
            return saved;
        }

        @Override
        public Optional<UserLevelProgress> findByUserId(UUID userId) {
            return Optional.ofNullable(byUser.get(userId));
        }

        @Override
        public List<UserLevelProgress> findTopByPoints(int limit) {
            return byUser.values().stream()
                    .sorted(Comparator.comparingLong(UserLevelProgress::totalPoints).reversed())
                    .limit(limit)
                    .toList();
        }
    }

    private static final class FakeTransactionRepository implements PointTransactionRepository {
        private final List<PointTransaction> all = new ArrayList<>();

        @Override
        public PointTransaction save(PointTransaction transaction) {
            all.add(transaction);
            return transaction;
        }

        @Override
        public boolean existsByIdempotencyKey(String idempotencyKey) {
            return all.stream().anyMatch(t -> t.idempotencyKey().equals(idempotencyKey));
        }

        @Override
        public boolean existsForSpot(UUID userId, UUID spotId, PointSourceType sourceType) {
            return all.stream().anyMatch(t -> t.userId().equals(userId) && spotId.equals(t.relatedSpotId())
                    && t.sourceType() == sourceType);
        }

        @Override
        public List<PointTransaction> findRecentByUserId(UUID userId, int limit) {
            return all.stream().filter(t -> t.userId().equals(userId)).limit(limit).toList();
        }

        private boolean reversed(PointTransaction t) {
            return all.stream().anyMatch(r -> t.id().equals(r.reversesTransactionId()));
        }

        /** Newest first, like the adapter (entries saved later count as newer). */
        @Override
        public List<PointTransaction> findUnreversedForSpot(UUID userId, UUID spotId, PointSourceType sourceType,
                                                            PointDirection direction) {
            List<PointTransaction> found = new ArrayList<>(all.stream()
                    .filter(t -> t.userId().equals(userId) && spotId.equals(t.relatedSpotId())
                            && t.sourceType() == sourceType && t.direction() == direction
                            && !t.isRefund() && !reversed(t))
                    .toList());
            java.util.Collections.reverse(found);
            return found;
        }

        @Override
        public List<PointTransaction> findUnreversedDeductionsForCase(UUID userId, UUID caseId) {
            return all.stream()
                    .filter(t -> t.userId().equals(userId) && caseId.equals(t.relatedCaseId())
                            && t.direction() == PointDirection.DEDUCTED && !t.isRefund() && !reversed(t))
                    .toList();
        }

        @Override
        public boolean existsRefundCausedBy(UUID eventId) {
            return all.stream().anyMatch(t -> t.isRefund() && eventId.equals(t.relatedEventId()));
        }
    }

    private static final class FakeSpotRejections implements SpotRejectionPenaltyRepository {
        private final Map<UUID, SpotRejection> bySpot = new HashMap<>();
        private final List<String> lockOrder;

        FakeSpotRejections(List<String> lockOrder) {
            this.lockOrder = lockOrder;
        }

        /** Runs once while the next caller waits for the lock: another transaction holding it commits. */
        private Runnable whileWaitingForTheLock;

        @Override
        public SpotRejection lockForUpdate(UUID parkingSpotId, Instant now) {
            lockOrder.add("row");
            Runnable other = whileWaitingForTheLock;
            whileWaitingForTheLock = null;
            if (other != null) {
                other.run();
            }
            return bySpot.computeIfAbsent(parkingSpotId, id -> new SpotRejection(id, null, null, null, null));
        }

        @Override
        public void save(SpotRejection rejection) {
            bySpot.put(rejection.parkingSpotId(), rejection);
        }
    }

    private static final class FakeMilestones implements ProducerMilestoneRepository {
        private final Map<String, Instant> first = new HashMap<>();

        @Override
        public Optional<Instant> firstSeen(String milestone) {
            return Optional.ofNullable(first.get(milestone));
        }

        @Override
        public void recordSeen(String milestone, Instant occurredAt, Instant now) {
            first.merge(milestone, occurredAt, (a, b) -> a.isBefore(b) ? a : b);
        }
    }

    private static final class FakeLevelRuleRepository implements LevelRuleRepository {
        @Override
        public List<LevelRule> findAll() {
            return List.of(
                    new LevelRule(1, 0, 99L, 300, 3, 20, false, false),
                    new LevelRule(2, 100, 299L, 500, 5, 40, false, false),
                    new LevelRule(3, 300, 699L, 1000, 10, 75, false, false),
                    new LevelRule(4, 700, 1499L, 1500, 15, 150, true, false),
                    new LevelRule(5, 1500, null, 2500, 25, 300, true, true));
        }
    }

    private static final class FakeRewardRuleRepository implements RewardRuleRepository {
        private final Map<String, RewardRule> byKey = new HashMap<>();

        FakeRewardRuleRepository() {
            byKey.put("PARKING_UPLOAD_OWNER", new RewardRule("PARKING_UPLOAD_OWNER", PointSourceType.PARKING_UPLOAD, 5, null));
            byKey.put("PARKING_VERIFIED_OWNER", new RewardRule("PARKING_VERIFIED_OWNER", PointSourceType.PARKING_VERIFIED, 20, null));
            byKey.put("PARKING_VERIFIED_VERIFIER", new RewardRule("PARKING_VERIFIED_VERIFIER", PointSourceType.PARKING_VERIFIED, 5, null));
            byKey.put("PARKING_CLAIMED_OWNER", new RewardRule("PARKING_CLAIMED_OWNER", PointSourceType.PARKING_CLAIMED, 30, null));
            byKey.put("PARKING_CLAIMED_CLAIMER", new RewardRule("PARKING_CLAIMED_CLAIMER", PointSourceType.PARKING_CLAIMED, 10, null));
        }

        @Override
        public Optional<RewardRule> findByRuleKey(String ruleKey) {
            return Optional.ofNullable(byKey.get(ruleKey));
        }
    }

    private static final class FakePenaltyRuleRepository implements PenaltyRuleRepository {
        private final Map<String, PenaltyRule> byKey = new HashMap<>();

        FakePenaltyRuleRepository() {
            byKey.put("PARKING_REJECTED_OWNER", new PenaltyRule("PARKING_REJECTED_OWNER", PointSourceType.PENALTY_ILLEGAL_RISK, 25, null));
            byKey.put("PENALTY_FAKE", new PenaltyRule("PENALTY_FAKE", PointSourceType.PENALTY_FAKE, 25, null));
            byKey.put("PENALTY_SPAM", new PenaltyRule("PENALTY_SPAM", PointSourceType.PENALTY_SPAM, 15, null));
        }

        @Override
        public Optional<PenaltyRule> findByRuleKey(String ruleKey) {
            return Optional.ofNullable(byKey.get(ruleKey));
        }
    }

    private static final class FakeTrustScoreRepository implements TrustScoreRepository {
        private final Map<UUID, TrustScore> byUser = new HashMap<>();

        /** Like the JPA adapter: a new row gets version 0 and every later save the next one. */
        @Override
        public TrustScore save(TrustScore trustScore) {
            TrustScore saved = new TrustScore(trustScore.userId(), trustScore.score(), trustScore.createdAt(),
                    trustScore.updatedAt(), trustScore.version() == null ? 0L : trustScore.version() + 1);
            byUser.put(trustScore.userId(), saved);
            return saved;
        }

        @Override
        public Optional<TrustScore> findByUserId(UUID userId) {
            return Optional.ofNullable(byUser.get(userId));
        }
    }

    private static final class FakeTrustRuleRepository implements TrustRuleRepository {
        private final Map<String, TrustRule> byKey = new HashMap<>();

        FakeTrustRuleRepository() {
            // Mirrors the V14 seed data.
            byKey.put("TRUST_SPOT_VERIFIED_OWNER", new TrustRule("TRUST_SPOT_VERIFIED_OWNER", 2, null));
            byKey.put("TRUST_SPOT_CLAIMED_OWNER", new TrustRule("TRUST_SPOT_CLAIMED_OWNER", 1, null));
            byKey.put("TRUST_SPOT_REJECTED_OWNER", new TrustRule("TRUST_SPOT_REJECTED_OWNER", -10, null));
            byKey.put("TRUST_MODERATION_PENALTY", new TrustRule("TRUST_MODERATION_PENALTY", -15, null));
        }

        @Override
        public Optional<TrustRule> findByRuleKey(String ruleKey) {
            return Optional.ofNullable(byKey.get(ruleKey));
        }
    }

    private static final class FakeTrustAdjustments implements TrustAdjustmentRepository {
        private final List<TrustAdjustment> all = new ArrayList<>();

        @Override
        public TrustAdjustment save(TrustAdjustment adjustment) {
            if (existsByIdempotencyKey(adjustment.idempotencyKey())
                    || (adjustment.isRefund() && isReversed(adjustment.reversesAdjustmentId()))) {
                throw new IllegalStateException("unique violation");
            }
            all.add(adjustment);
            return adjustment;
        }

        @Override
        public boolean existsByIdempotencyKey(String idempotencyKey) {
            return all.stream().anyMatch(a -> a.idempotencyKey().equals(idempotencyKey));
        }

        @Override
        public Optional<TrustAdjustment> findByIdempotencyKey(String idempotencyKey) {
            return all.stream().filter(a -> a.idempotencyKey().equals(idempotencyKey)).findFirst();
        }

        @Override
        public Optional<TrustAdjustment> findOriginalForCase(UUID userId, UUID caseId, String ruleKey) {
            return all.stream()
                    .filter(a -> a.userId().equals(userId) && caseId.equals(a.relatedCaseId())
                            && a.ruleKey().equals(ruleKey) && !a.isRefund()
                            && !a.idempotencyKey().startsWith("refund:"))
                    .reduce((first, second) -> second);
        }

        @Override
        public boolean isReversed(UUID adjustmentId) {
            return all.stream().anyMatch(a -> adjustmentId.equals(a.reversesAdjustmentId()));
        }

        @Override
        public boolean existsByRelatedEventId(UUID eventId) {
            return all.stream().anyMatch(a -> eventId.equals(a.relatedEventId()));
        }
    }

    /** Mirrors {@code ReversalMarkRepositoryAdapter}: kept until erasure, no inbox expiry. */
    private static final class FakeReversalMarks implements ReversalMarkRepository {
        private record Appeal(UUID caseId, UUID userId, UUID spotId) { }

        private static final class Undo {
            final UUID undoEventId;
            final UUID spotId;
            final UUID claimerId;
            final Instant claimedAt;
            UUID consumedBy;

            Undo(UUID undoEventId, UUID spotId, UUID claimerId, Instant claimedAt) {
                this.undoEventId = undoEventId;
                this.spotId = spotId;
                this.claimerId = claimerId;
                this.claimedAt = claimedAt;
            }
        }

        private final List<Appeal> appeals = new ArrayList<>();
        private final List<Undo> undos = new ArrayList<>();

        @Override
        public Optional<Instant> ledgerStartedAt() {
            return Optional.of(LEDGER_START);
        }

        @Override
        public void recordAppealReversal(UUID caseId, UUID userId, String targetType, UUID spotId,
                                         UUID reversalEventId, Instant now) {
            if (!appealReversedForCase(caseId)) {
                appeals.add(new Appeal(caseId, userId, spotId));
            }
        }

        @Override
        public boolean appealReversedForCase(UUID caseId) {
            return appeals.stream().anyMatch(a -> a.caseId().equals(caseId));
        }

        @Override
        public boolean appealReversedForSpot(UUID spotId, UUID ownerId) {
            return appeals.stream().anyMatch(a -> spotId.equals(a.spotId()) && a.userId().equals(ownerId));
        }

        @Override
        public boolean claimUndoRecorded(UUID undoEventId) {
            return undos.stream().anyMatch(u -> u.undoEventId.equals(undoEventId));
        }

        @Override
        public void recordPendingClaimUndo(UUID undoEventId, UUID spotId, UUID claimerId, UUID ownerId,
                                           Instant claimedAt, Instant now) {
            if (!claimUndoRecorded(undoEventId)) {
                undos.add(new Undo(undoEventId, spotId, claimerId, claimedAt));
            }
        }

        @Override
        public boolean claimCancelledByUndo(UUID claimEventId) {
            return undos.stream().anyMatch(u -> claimEventId.equals(u.consumedBy));
        }

        @Override
        public boolean cancelClaimByPendingUndo(UUID spotId, UUID claimerId, Instant claimedAt, UUID claimEventId) {
            Optional<Undo> match = undos.stream()
                    .filter(u -> u.consumedBy == null && u.spotId.equals(spotId) && u.claimerId.equals(claimerId)
                            && (u.claimedAt == null || claimedAt == null
                                    || Math.abs(java.time.Duration.between(u.claimedAt, claimedAt).toMillis()) <= 1000))
                    .findFirst();
            match.ifPresent(u -> u.consumedBy = claimEventId);
            return match.isPresent();
        }
    }

    private static final class FakeInboxRepository implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }

        /** Inbox rows are deleted after the retention period. */
        void expireAll() {
            claimed.clear();
        }
    }

    private static final class FakeOutbox implements OutboxEventAppender {
        private final List<GamificationEvent> events = new ArrayList<>();

        @Override
        public void append(GamificationEvent event) {
            events.add(event);
        }

        List<GamificationEvent> eventsOfType(String typePrefix) {
            return events.stream().filter(e -> e.eventType().equals(typePrefix)).toList();
        }
    }
}
