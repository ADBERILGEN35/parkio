package com.parkio.gamification.application;

import com.parkio.gamification.application.event.ModerationCaseResolvedEvent;
import com.parkio.gamification.application.event.ParkingSpotActivatedEvent;
import com.parkio.gamification.application.event.ParkingSpotClaimedEvent;
import com.parkio.gamification.application.event.ParkingSpotCreatedEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectedByModeratorEvent;
import com.parkio.gamification.application.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.gamification.application.event.ParkingSpotVerifiedEvent;
import com.parkio.gamification.application.port.ContributionSnapshotRepository;
import com.parkio.gamification.application.port.GamificationOwnerFence;
import com.parkio.gamification.application.port.InboxEventRepository;
import com.parkio.gamification.application.port.LevelRuleRepository;
import com.parkio.gamification.application.port.OutboxEventAppender;
import com.parkio.gamification.application.port.PenaltyRuleRepository;
import com.parkio.gamification.application.port.PointTransactionRepository;
import com.parkio.gamification.application.port.ProducerMilestoneRepository;
import com.parkio.gamification.application.port.RewardRuleRepository;
import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository;
import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository.SpotRejection;
import com.parkio.gamification.application.port.TrustRuleRepository;
import com.parkio.gamification.application.port.TrustScoreRepository;
import com.parkio.gamification.application.port.UserLevelProgressRepository;
import com.parkio.gamification.application.result.LevelView;
import com.parkio.gamification.domain.AccessPolicy;
import com.parkio.gamification.domain.ContributionSnapshot;
import com.parkio.gamification.domain.LevelRule;
import com.parkio.gamification.domain.LevelRuleSet;
import com.parkio.gamification.domain.PenaltyRule;
import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import com.parkio.gamification.domain.RewardRule;
import com.parkio.gamification.domain.TrustRule;
import com.parkio.gamification.domain.TrustScore;
import com.parkio.gamification.domain.UserLevelProgress;
import com.parkio.gamification.domain.event.ContributionScoreUpdatedEvent;
import com.parkio.gamification.domain.event.PointsDeductedEvent;
import com.parkio.gamification.domain.event.PointsEarnedEvent;
import com.parkio.gamification.domain.event.TrustScoreUpdatedEvent;
import com.parkio.gamification.domain.event.UserLevelChangedEvent;
import com.parkio.gamification.domain.exception.GamificationErrorCode;
import com.parkio.gamification.domain.exception.GamificationException;
import java.time.Clock;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Gamification use cases: consuming parking events to award/deduct points
 * (idempotently), recomputing levels, and serving progress / level / access-policy
 * / leaderboard reads. Depends only on domain types and ports; persistence and
 * messaging sit behind the ports (ai-context/01).
 *
 * <p>This service owns points, levels, rewards/penalties, contribution score and
 * access policy only — never parking lifecycle, profiles, media or notifications
 * (ai-context/03). Point values come from seeded DB rules, not hardcoded here.
 */
@Service
@Transactional
public class GamificationApplicationService {

    private final UserLevelProgressRepository progressRepository;
    private final PointTransactionRepository pointTransactions;
    private final LevelRuleRepository levelRules;
    private final RewardRuleRepository rewardRules;
    private final PenaltyRuleRepository penaltyRules;
    private final TrustScoreRepository trustScores;
    private final TrustRuleRepository trustRules;
    private final ContributionSnapshotRepository contributionSnapshots;
    private final InboxEventRepository inbox;
    private final OutboxEventAppender outbox;
    private final GamificationOwnerFence ownerFence;
    private final SpotRejectionPenaltyRepository spotRejections;
    private final ProducerMilestoneRepository producerMilestones;
    private final LeaderboardSettings leaderboardSettings;
    private final Clock clock;

    public GamificationApplicationService(UserLevelProgressRepository progressRepository,
                                          PointTransactionRepository pointTransactions,
                                          LevelRuleRepository levelRules,
                                          RewardRuleRepository rewardRules,
                                          PenaltyRuleRepository penaltyRules,
                                          TrustScoreRepository trustScores,
                                          TrustRuleRepository trustRules,
                                          ContributionSnapshotRepository contributionSnapshots,
                                          InboxEventRepository inbox,
                                          OutboxEventAppender outbox,
                                          GamificationOwnerFence ownerFence,
                                          SpotRejectionPenaltyRepository spotRejections,
                                          ProducerMilestoneRepository producerMilestones,
                                          LeaderboardSettings leaderboardSettings,
                                          Clock clock) {
        this.progressRepository = progressRepository;
        this.pointTransactions = pointTransactions;
        this.levelRules = levelRules;
        this.rewardRules = rewardRules;
        this.penaltyRules = penaltyRules;
        this.trustScores = trustScores;
        this.trustRules = trustRules;
        this.contributionSnapshots = contributionSnapshots;
        this.inbox = inbox;
        this.outbox = outbox;
        this.ownerFence = ownerFence;
        this.spotRejections = spotRejections;
        this.producerMilestones = producerMilestones;
        this.leaderboardSettings = leaderboardSettings;
        this.clock = clock;
    }

    // --- Event handlers (invoked directly for now; a Kafka consumer will call them) ---

    /** Owner reward for submitting a spot that is already publicly ACTIVE (legacy path). */
    public void handleParkingSpotCreated(ParkingSpotCreatedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotCreated")) {
            return;
        }
        // Skip awards while AI publication gate has not passed; deferred to Activated.
        if (isPendingPublication(event.status())) {
            return;
        }
        RewardRule rule = reward(RewardRuleKeys.UPLOAD_OWNER);
        award(event.ownerUserId(), transactionKey(event.eventId(), RewardRuleKeys.UPLOAD_OWNER),
                rule, event.eventId(), event.parkingSpotId());
    }

    /** Owner upload reward when AI publishes the spot (ACTIVE). */
    public void handleParkingSpotActivated(ParkingSpotActivatedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotActivated")) {
            return;
        }
        RewardRule rule = reward(RewardRuleKeys.UPLOAD_OWNER);
        award(event.ownerUserId(), transactionKey(event.eventId(), RewardRuleKeys.UPLOAD_OWNER),
                rule, event.eventId(), event.parkingSpotId());
    }

    private static boolean isPendingPublication(String status) {
        return "PENDING_VALIDATION".equals(status) || "PENDING_REVIEW".equals(status);
    }

    /** Owner + verifier rewards (and an owner trust gain) when a spot is confirmed available. */
    public void handleParkingSpotVerified(ParkingSpotVerifiedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotVerified")) {
            return;
        }
        if (event.isAvailable()) {
            award(event.ownerUserId(), transactionKey(event.eventId(), RewardRuleKeys.VERIFIED_OWNER),
                    reward(RewardRuleKeys.VERIFIED_OWNER), event.eventId(), event.parkingSpotId());
            award(event.actorUserId(), transactionKey(event.eventId(), RewardRuleKeys.VERIFIED_VERIFIER),
                    reward(RewardRuleKeys.VERIFIED_VERIFIER), event.eventId(), event.parkingSpotId());
            applyTrust(event.ownerUserId(), TrustRuleKeys.SPOT_VERIFIED_OWNER, event.eventId());
        }
    }

    /** Owner + claimer rewards (and an owner trust gain) when a spot is successfully claimed. */
    public void handleParkingSpotClaimed(ParkingSpotClaimedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotClaimed")) {
            return;
        }
        award(event.ownerUserId(), transactionKey(event.eventId(), RewardRuleKeys.CLAIMED_OWNER),
                reward(RewardRuleKeys.CLAIMED_OWNER), event.eventId(), event.parkingSpotId());
        award(event.actorUserId(), transactionKey(event.eventId(), RewardRuleKeys.CLAIMED_CLAIMER),
                reward(RewardRuleKeys.CLAIMED_CLAIMER), event.eventId(), event.parkingSpotId());
        applyTrust(event.ownerUserId(), TrustRuleKeys.SPOT_CLAIMED_OWNER, event.eventId());
    }

    /**
     * The owner of a spot a moderator rejected loses points and trust once per spot, and only
     * when the moderator's decision names the owner (cases opened from a community "illegal or
     * risky" signal). A decision parking-service ignored must not cost anything: once
     * parking-service is known to publish {@code ParkingSpotRejectionApplied} (an earlier one was
     * consumed), the penalty waits for it; before that, the decision is penalised as it arrives.
     */
    public void handleParkingSpotRejectedByModerator(ParkingSpotRejectedByModeratorEvent event) {
        if (!claimEvent(event.eventId(), ParkingSpotRejectedByModeratorEvent.TYPE)) {
            return;
        }
        UUID owner = event.ownerUserId();
        if (owner == null || event.parkingSpotId() == null || !ownerFence.admitWrite(owner)) {
            return;
        }
        Instant now = clock.instant();
        Instant rejectedAt = event.occurredAt() != null ? event.occurredAt() : now;
        SpotRejection rejection = spotRejections.lockForUpdate(event.parkingSpotId(), now);
        if (rejection.penalisedAt() != null) {
            return;
        }
        rejection = rejection.namingOwner(owner, rejectedAt);
        if (rejection.appliedAt() != null || !rejectionProducerRunningAt(rejectedAt)) {
            penaliseRejectedOwner(rejection, event.eventId());
        } else {
            spotRejections.save(rejection);
        }
    }

    /**
     * parking-service applied a rejection. A moderator's one completes the owner penalty when
     * the moderator's decision named the owner, now or when that event arrives. An AI rejection
     * penalises no one.
     */
    public void handleParkingSpotRejectionApplied(ParkingSpotRejectionAppliedEvent event) {
        if (!claimEvent(event.eventId(), ParkingSpotRejectionAppliedEvent.TYPE)) {
            return;
        }
        Instant now = clock.instant();
        Instant appliedAt = event.occurredAt() != null ? event.occurredAt() : now;
        producerMilestones.recordSeen(ParkingSpotRejectionAppliedEvent.TYPE, appliedAt, now);
        if (!event.byModerator() || event.parkingSpotId() == null) {
            return;
        }
        // Fence before the row lock, in the order erasure takes them (fence, then the owner's rows).
        UUID owner = event.ownerUserId();
        if (owner != null && !ownerFence.admitWrite(owner)) {
            return;
        }
        SpotRejection rejection = spotRejections.lockForUpdate(event.parkingSpotId(), now);
        if (rejection.penalisedAt() != null) {
            return;
        }
        rejection = rejection.applied(appliedAt);
        UUID named = rejection.ownerUserId();
        if (named != null && (named.equals(owner) || ownerFence.admitWrite(named))) {
            penaliseRejectedOwner(rejection, event.eventId());
        } else {
            spotRejections.save(rejection);
        }
    }

    /** Whether a parking-service that publishes applied rejections was running at {@code at}. */
    private boolean rejectionProducerRunningAt(Instant at) {
        return producerMilestones.firstSeen(ParkingSpotRejectionAppliedEvent.TYPE)
                .map(first -> !at.isBefore(first))
                .orElse(false);
    }

    /**
     * Takes the rejection penalty from the owner once per spot. The ledger check also covers a
     * penalty recorded before this table existed (keyed by the moderator's event id), so a late
     * redelivery of that event cannot take points or trust twice.
     */
    private void penaliseRejectedOwner(SpotRejection rejection, UUID causeEventId) {
        UUID owner = rejection.ownerUserId();
        UUID spotId = rejection.parkingSpotId();
        PenaltyRule rule = penalty(RewardRuleKeys.REJECTED_OWNER);
        if (!pointTransactions.existsForSpot(owner, spotId, rule.sourceType())
                && deduct(owner, "spot:" + spotId + ":" + RewardRuleKeys.REJECTED_OWNER, rule,
                        causeEventId, spotId)) {
            applyTrust(owner, TrustRuleKeys.SPOT_REJECTED_OWNER, causeEventId);
        }
        spotRejections.save(rejection.penalised(clock.instant()));
    }

    /**
     * Admin trust/point penalties decided by moderation on a USER-targeted case
     * (ai-context/02: moderation decides, gamification computes). {@code REDUCE_TRUST}
     * applies the seeded {@code TRUST_MODERATION_PENALTY} trust rule; {@code DEDUCT_POINTS}
     * applies the seeded fake/spam penalty selected by the case reason. Other actions
     * (SUSPEND_USER, REJECT, ...) are handled elsewhere and only marked processed here.
     */
    public void handleModerationCaseResolved(ModerationCaseResolvedEvent event) {
        if (!claimEvent(event.eventId(), "ModerationCaseResolved")) {
            return;
        }
        if (event.targetsUser()) {
            if (ModerationCaseResolvedEvent.ACTION_REDUCE_TRUST.equals(event.action())) {
                applyTrust(event.targetId(), TrustRuleKeys.MODERATION_PENALTY, event.eventId());
            } else if (ModerationCaseResolvedEvent.ACTION_DEDUCT_POINTS.equals(event.action())) {
                String ruleKey = penaltyRuleKeyFor(event.reason());
                deduct(event.targetId(), transactionKey(event.eventId(), ruleKey),
                        penalty(ruleKey), event.eventId(), null);
            }
        }
    }

    // --- Queries ---

    @Transactional(readOnly = true)
    public UserLevelProgress getProgress(UUID userId) {
        return loadProgressOrDefault(userId);
    }

    @Transactional(readOnly = true)
    public List<PointTransaction> getRecentTransactions(UUID userId, int limit) {
        return pointTransactions.findRecentByUserId(userId, limit);
    }

    @Transactional(readOnly = true)
    public LevelView getLevelView(UUID userId) {
        UserLevelProgress progress = loadProgressOrDefault(userId);
        LevelRuleSet rules = levelRuleSet();
        LevelRule current = rules.ruleForLevel(progress.currentLevel());
        Long nextMin = rules.rules().stream()
                .filter(rule -> rule.level() == current.level() + 1)
                .map(LevelRule::minPoints)
                .findFirst()
                .orElse(null);
        return new LevelView(userId, progress.currentLevel(), progress.totalPoints(),
                current.minPoints(), nextMin);
    }

    @Transactional(readOnly = true)
    public AccessPolicy getAccessPolicy(UUID userId) {
        UserLevelProgress progress = loadProgressOrDefault(userId);
        LevelRule rule = levelRuleSet().ruleForLevel(progress.currentLevel());
        return AccessPolicy.from(userId, rule);
    }

    @Transactional(readOnly = true)
    public List<LevelRule> getLevels() {
        return levelRuleSet().rules();
    }

    @Transactional(readOnly = true)
    public List<UserLevelProgress> getLeaderboard(Integer requestedLimit) {
        return progressRepository.findTopByPoints(resolveLeaderboardLimit(requestedLimit));
    }

    // --- Internals ---

    private void award(UUID userId, String idempotencyKey, RewardRule rule,
                       UUID relatedEventId, UUID relatedSpotId) {
        applyPoints(userId, idempotencyKey, rule.sourceType(), PointDirection.EARNED, rule.points(),
                relatedEventId, relatedSpotId);
    }

    private boolean deduct(UUID userId, String idempotencyKey, PenaltyRule rule,
                           UUID relatedEventId, UUID relatedSpotId) {
        return applyPoints(userId, idempotencyKey, rule.sourceType(), PointDirection.DEDUCTED, rule.points(),
                relatedEventId, relatedSpotId);
    }

    /**
     * Applies one point change idempotently: skips if the key was already used,
     * otherwise updates progress, writes the ledger entry, and appends the points /
     * level-change / contribution outbox events — all in the caller's transaction. Returns
     * whether a ledger entry was written.
     */
    private boolean applyPoints(UUID userId, String idempotencyKey, PointSourceType sourceType,
                             PointDirection direction, long magnitude, UUID relatedEventId, UUID relatedSpotId) {
        if (!ownerFence.admitWrite(userId)) {
            return false;
        }
        if (pointTransactions.existsByIdempotencyKey(idempotencyKey)) {
            return false;
        }
        Instant now = clock.instant();
        UserLevelProgress progress = progressRepository.findByUserId(userId)
                .orElseGet(() -> UserLevelProgress.createDefault(userId, now));
        int previousLevel = progress.currentLevel();
        long previousTotal = progress.totalPoints();

        long delta = direction == PointDirection.EARNED ? magnitude : -magnitude;
        progress.applyPoints(delta, levelRuleSet(), now);
        UserLevelProgress saved = progressRepository.save(progress);
        // The total never goes below zero, so a penalty can take less than its rule says.
        long applied = Math.abs(saved.totalPoints() - previousTotal);

        pointTransactions.save(PointTransaction.record(userId, idempotencyKey, sourceType, direction,
                applied, relatedEventId, relatedSpotId, now));

        long version = savedVersion(saved.version());
        if (direction == PointDirection.EARNED) {
            outbox.append(PointsEarnedEvent.of(userId, applied, sourceType, saved.totalPoints(),
                    relatedEventId, now, version));
        } else if (applied > 0) {
            outbox.append(PointsDeductedEvent.of(userId, applied, sourceType, saved.totalPoints(),
                    relatedEventId, now, version));
        }

        if (saved.currentLevel() != previousLevel) {
            outbox.append(UserLevelChangedEvent.of(userId, previousLevel, saved.currentLevel(),
                    saved.totalPoints(), now, version));
        }

        // Simplified contribution score (lifetime points) until a decay job lands.
        contributionSnapshots.save(ContributionSnapshot.capture(userId, saved.totalPoints(), now));
        outbox.append(ContributionScoreUpdatedEvent.of(userId, saved.totalPoints(), now));
        return true;
    }

    /**
     * Applies a seeded trust rule to the user's trust score (created lazily at the
     * initial 100). Clamped no-ops (e.g. a gain at 100) neither persist nor emit; real
     * changes save the aggregate and append a {@code TrustScoreUpdated} outbox event in
     * the caller's transaction. Idempotency comes from the caller's inbox dedup.
     */
    private void applyTrust(UUID userId, String ruleKey, UUID relatedEventId) {
        if (userId == null) {
            return;
        }
        if (!ownerFence.admitWrite(userId)) {
            return;
        }
        TrustRule rule = trustRules.findByRuleKey(ruleKey)
                .orElseThrow(() -> new GamificationException(GamificationErrorCode.RULE_NOT_CONFIGURED,
                        "Missing trust rule: " + ruleKey));
        Instant now = clock.instant();
        TrustScore trust = trustScores.findByUserId(userId)
                .orElseGet(() -> TrustScore.createDefault(userId, now));
        int previousScore = trust.score();
        if (trust.apply(rule.delta(), now)) {
            TrustScore saved = trustScores.save(trust);
            outbox.append(TrustScoreUpdatedEvent.of(userId, previousScore, saved.score(),
                    ruleKey, relatedEventId, now, savedVersion(saved.version())));
        }
    }

    /** The row version a save produced; projections order snapshots by it (U12). */
    private static long savedVersion(Long version) {
        if (version == null) {
            throw new IllegalStateException("A saved gamification aggregate has no version");
        }
        return version;
    }

    /** Maps a moderation case reason to the seeded DEDUCT_POINTS penalty rule. */
    private static String penaltyRuleKeyFor(String reason) {
        return "FAKE_PHOTO".equals(reason) || "OLD_PHOTO".equals(reason) || "DUPLICATE_PHOTO".equals(reason)
                ? PenaltyRuleKeys.FAKE
                : PenaltyRuleKeys.SPAM;
    }

    private UserLevelProgress loadProgressOrDefault(UUID userId) {
        return progressRepository.findByUserId(userId)
                .orElseGet(() -> UserLevelProgress.createDefault(userId, clock.instant()));
    }

    private LevelRuleSet levelRuleSet() {
        return new LevelRuleSet(levelRules.findAll());
    }

    private boolean claimEvent(UUID eventId, String eventType) {
        return inbox.tryClaim(eventId, eventType, clock.instant());
    }

    private RewardRule reward(String ruleKey) {
        return rewardRules.findByRuleKey(ruleKey)
                .orElseThrow(() -> new GamificationException(GamificationErrorCode.RULE_NOT_CONFIGURED,
                        "Missing reward rule: " + ruleKey));
    }

    private PenaltyRule penalty(String ruleKey) {
        return penaltyRules.findByRuleKey(ruleKey)
                .orElseThrow(() -> new GamificationException(GamificationErrorCode.RULE_NOT_CONFIGURED,
                        "Missing penalty rule: " + ruleKey));
    }

    private int resolveLeaderboardLimit(Integer requested) {
        if (requested == null) {
            return leaderboardSettings.defaultLimit();
        }
        if (requested <= 0 || requested > leaderboardSettings.maxLimit()) {
            throw new IllegalArgumentException(
                    "limit must be between 1 and " + leaderboardSettings.maxLimit());
        }
        return requested;
    }

    private static String transactionKey(UUID eventId, String ruleKey) {
        return eventId + ":" + ruleKey;
    }
}
