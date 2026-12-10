package com.parkio.gamification.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.gamification.application.event.ModerationCaseResolvedEvent;
import com.parkio.gamification.application.event.ParkingSpotActivatedEvent;
import com.parkio.gamification.application.event.ParkingSpotClaimedEvent;
import com.parkio.gamification.application.event.ParkingSpotCreatedEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.gamification.application.event.ParkingSpotVerifiedEvent;
import com.parkio.gamification.application.port.GamificationOwnerFence;
import com.parkio.gamification.application.port.ContributionSnapshotRepository;
import com.parkio.gamification.application.port.InboxEventRepository;
import com.parkio.gamification.application.port.LevelRuleRepository;
import com.parkio.gamification.application.port.OutboxEventAppender;
import com.parkio.gamification.application.port.PenaltyRuleRepository;
import com.parkio.gamification.application.port.PointTransactionRepository;
import com.parkio.gamification.application.port.ProducerMilestoneRepository;
import com.parkio.gamification.application.port.RewardRuleRepository;
import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository;
import com.parkio.gamification.application.port.TrustRuleRepository;
import com.parkio.gamification.application.port.TrustScoreRepository;
import com.parkio.gamification.application.port.UserLevelProgressRepository;
import com.parkio.gamification.domain.AccessPolicy;
import com.parkio.gamification.domain.ContributionSnapshot;
import com.parkio.gamification.domain.LevelRule;
import com.parkio.gamification.domain.PenaltyRule;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import com.parkio.gamification.domain.RewardRule;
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

/**
 * Behavioural unit tests for {@link GamificationApplicationService} using in-memory
 * fake ports (seeded with the same rule data Flyway provides) — no Spring, no DB.
 */
class GamificationApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-07T12:00:00Z");

    private FakeProgressRepository progress;
    private FakeTransactionRepository transactions;
    private FakeLevelRuleRepository levelRules;
    private FakeRewardRuleRepository rewardRules;
    private FakePenaltyRuleRepository penaltyRules;
    private FakeTrustScoreRepository trustScores;
    private FakeTrustRuleRepository trustRules;
    private FakeContributionSnapshotRepository snapshots;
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
        snapshots = new FakeContributionSnapshotRepository();
        inbox = new FakeInboxRepository();
        outbox = new FakeOutbox();
        spotRejections = new FakeSpotRejections(lockOrder);
        milestones = new FakeMilestones();
        service = new GamificationApplicationService(progress, transactions, levelRules, rewardRules,
                penaltyRules, trustScores, trustRules, snapshots, inbox, outbox,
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
                "MANUAL_MODERATOR_REJECTION", at);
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
    }

    private static final class FakeSpotRejections implements SpotRejectionPenaltyRepository {
        private final Map<UUID, SpotRejection> bySpot = new HashMap<>();
        private final List<String> lockOrder;

        FakeSpotRejections(List<String> lockOrder) {
            this.lockOrder = lockOrder;
        }

        @Override
        public SpotRejection lockForUpdate(UUID parkingSpotId, Instant now) {
            lockOrder.add("row");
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

    private static final class FakeContributionSnapshotRepository implements ContributionSnapshotRepository {
        private final List<ContributionSnapshot> all = new ArrayList<>();

        @Override
        public ContributionSnapshot save(ContributionSnapshot snapshot) {
            all.add(snapshot);
            return snapshot;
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
