package com.parkio.gamification.application;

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
import com.parkio.gamification.application.port.ReversalMarkRepository;
import com.parkio.gamification.application.port.RewardRuleRepository;
import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository;
import com.parkio.gamification.application.port.SpotRejectionPenaltyRepository.SpotRejection;
import com.parkio.gamification.application.port.TrustAdjustmentRepository;
import com.parkio.gamification.application.port.TrustRuleRepository;
import com.parkio.gamification.application.port.TrustScoreRepository;
import com.parkio.gamification.application.port.UserLevelProgressRepository;
import com.parkio.gamification.application.result.LevelView;
import com.parkio.gamification.domain.AccessPolicy;
import com.parkio.gamification.domain.LevelRule;
import com.parkio.gamification.domain.LevelRuleSet;
import com.parkio.gamification.domain.PenaltyRule;
import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import com.parkio.gamification.domain.RewardRule;
import com.parkio.gamification.domain.TrustAdjustment;
import com.parkio.gamification.domain.TrustRule;
import com.parkio.gamification.domain.TrustScore;
import com.parkio.gamification.domain.UserLevelProgress;
import com.parkio.gamification.domain.event.PointsDeductedEvent;
import com.parkio.gamification.domain.event.PointsEarnedEvent;
import com.parkio.gamification.domain.event.TrustScoreUpdatedEvent;
import com.parkio.gamification.domain.event.UserLevelChangedEvent;
import com.parkio.gamification.domain.exception.GamificationErrorCode;
import com.parkio.gamification.domain.exception.GamificationException;
import java.time.Clock;
import java.time.Instant;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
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

    private static final Logger log = LoggerFactory.getLogger(GamificationApplicationService.class);

    /** Prefix of a refund's idempotency key; the rest names what it gives back. */
    static final String REFUND_KEY_PREFIX = "refund:";

    private final UserLevelProgressRepository progressRepository;
    private final PointTransactionRepository pointTransactions;
    private final LevelRuleRepository levelRules;
    private final RewardRuleRepository rewardRules;
    private final PenaltyRuleRepository penaltyRules;
    private final TrustScoreRepository trustScores;
    private final TrustRuleRepository trustRules;
    private final TrustAdjustmentRepository trustAdjustments;
    private final ReversalMarkRepository reversalMarks;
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
                                          TrustAdjustmentRepository trustAdjustments,
                                          ReversalMarkRepository reversalMarks,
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
        this.trustAdjustments = trustAdjustments;
        this.reversalMarks = reversalMarks;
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
            applyTrustRule(event.ownerUserId(), TrustRuleKeys.SPOT_VERIFIED_OWNER,
                    transactionKey(event.eventId(), TrustRuleKeys.SPOT_VERIFIED_OWNER), event.eventId(), null,
                    event.parkingSpotId());
        }
    }

    /**
     * Owner + claimer rewards (and an owner trust gain) when a spot is successfully claimed. A claim
     * whose undo was handled first (its pending undo mark names the spot, the claimer and the claim
     * time) earns nothing, also when it is redelivered later.
     */
    public void handleParkingSpotClaimed(ParkingSpotClaimedEvent event) {
        if (!claimEvent(event.eventId(), "ParkingSpotClaimed")) {
            return;
        }
        if (event.parkingSpotId() != null && event.actorUserId() != null
                && (reversalMarks.claimCancelledByUndo(event.eventId())
                        || reversalMarks.cancelClaimByPendingUndo(event.parkingSpotId(), event.actorUserId(),
                                event.occurredAt(), event.eventId()))) {
            log.info("Claim {} of spot {} was undone before it arrived; it earns nothing",
                    event.eventId(), event.parkingSpotId());
            return;
        }
        award(event.ownerUserId(), transactionKey(event.eventId(), RewardRuleKeys.CLAIMED_OWNER),
                reward(RewardRuleKeys.CLAIMED_OWNER), event.eventId(), event.parkingSpotId());
        award(event.actorUserId(), transactionKey(event.eventId(), RewardRuleKeys.CLAIMED_CLAIMER),
                reward(RewardRuleKeys.CLAIMED_CLAIMER), event.eventId(), event.parkingSpotId());
        applyTrustRule(event.ownerUserId(), TrustRuleKeys.SPOT_CLAIMED_OWNER,
                transactionKey(event.eventId(), TrustRuleKeys.SPOT_CLAIMED_OWNER), event.eventId(), null,
                event.parkingSpotId());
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
     * the moderator's decision named the owner, now or when that event arrives, and the spot was
     * published (C17: {@code wasPublished} not false). An AI rejection penalises no one.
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
        if (!event.spotWasPublished()) {
            // C17: a spot rejected before anyone could see it costs nothing; the row records that the
            // spot is done, so a duplicate (even one saying it was published) changes nothing.
            log.info("Rejection of spot {} came before it was published; the owner is not charged",
                    event.parkingSpotId());
            spotRejections.save(rejection.penalised(now));
            return;
        }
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
     * redelivery of that event cannot take points or trust twice. An accepted appeal handled
     * before the penalty (its mark names the spot and the owner) leaves nothing to take.
     */
    private void penaliseRejectedOwner(SpotRejection rejection, UUID causeEventId) {
        UUID owner = rejection.ownerUserId();
        UUID spotId = rejection.parkingSpotId();
        PenaltyRule rule = penalty(RewardRuleKeys.REJECTED_OWNER);
        if (reversalMarks.appealReversedForSpot(spotId, owner)) {
            log.info("Rejection of spot {} was reversed on appeal before its penalty; nothing is taken", spotId);
        } else if (!pointTransactions.existsForSpot(owner, spotId, rule.sourceType())
                && deduct(owner, "spot:" + spotId + ":" + RewardRuleKeys.REJECTED_OWNER, rule,
                        causeEventId, spotId)) {
            applyTrustRule(owner, TrustRuleKeys.SPOT_REJECTED_OWNER, spotRejectionTrustKey(spotId), causeEventId,
                    null, spotId);
        }
        spotRejections.save(rejection.penalised(clock.instant()));
    }

    /**
     * Admin trust/point penalties decided by moderation on a USER-targeted case
     * (ai-context/02: moderation decides, gamification computes). {@code REDUCE_TRUST}
     * applies the seeded {@code TRUST_MODERATION_PENALTY} trust rule; {@code DEDUCT_POINTS}
     * applies the seeded fake/spam penalty selected by the case reason. Both record the case id, so
     * an accepted appeal finds what the decision took. Other actions (SUSPEND_USER, REJECT, ...) are
     * handled elsewhere and only marked processed here.
     */
    public void handleModerationCaseResolved(ModerationCaseResolvedEvent event) {
        if (!claimEvent(event.eventId(), "ModerationCaseResolved")) {
            return;
        }
        // The sentinel stands for erased users (D-P7): nobody is behind it to take anything from.
        if (event.targetsUser() && !AccountErasureHandler.ERASED_USER_SENTINEL.equals(event.targetId())) {
            if (event.caseId() != null && reversalMarks.appealReversedForCase(event.caseId())) {
                // The appeal was accepted before this decision was handled (C16): it costs nothing.
                log.info("Penalty of case {} arrived after its accepted appeal; nothing is taken", event.caseId());
            } else if (ModerationCaseResolvedEvent.ACTION_REDUCE_TRUST.equals(event.action())) {
                applyTrustRule(event.targetId(), TrustRuleKeys.MODERATION_PENALTY,
                        transactionKey(event.eventId(), TrustRuleKeys.MODERATION_PENALTY), event.eventId(),
                        event.caseId(), null);
            } else if (ModerationCaseResolvedEvent.ACTION_DEDUCT_POINTS.equals(event.action())) {
                String ruleKey = penaltyRuleKeyFor(event.reason());
                PenaltyRule rule = penalty(ruleKey);
                applyPoints(event.targetId(), transactionKey(event.eventId(), ruleKey), rule.sourceType(),
                        PointDirection.DEDUCTED, rule.points(), event.eventId(), null, event.caseId(), null);
            }
        }
    }

    private static String legacyModerationRefundKey(UUID caseId) {
        return REFUND_KEY_PREFIX + "case:" + caseId + ":" + TrustRuleKeys.MODERATION_PENALTY;
    }

    /**
     * An appeal against a case decision was accepted: gives back, once per case, what that decision
     * cost the appellant, as new ledger rows (C16). A spot rejection gives back the owner's penalty
     * row of that spot and its trust loss; {@code DEDUCT_POINTS} the deduction recorded for the case;
     * {@code REDUCE_TRUST} the trust loss recorded for the case. With no record, a case decided before
     * the trust ledger started gets the rule's amount back; otherwise its penalty was not handled yet
     * and, finding this case's mark, will take nothing. A suspension took nothing here (auth-service
     * lifts it). Trust never goes above 100.
     */
    public void handleModerationDecisionReversed(ModerationDecisionReversedEvent event) {
        if (!claimEvent(event.eventId(), ModerationDecisionReversedEvent.TYPE)) {
            return;
        }
        UUID user = event.userId();
        UUID caseId = event.caseId();
        // moderation-service names the sentinel where the appellant was erased (D-P7): nothing to give back.
        if (user == null || caseId == null || AccountErasureHandler.ERASED_USER_SENTINEL.equals(user)
                || !ownerFence.admitWrite(user)) {
            return;
        }
        // The mark outlives the inbox row: a redelivery finds it and changes nothing, and a penalty
        // of this case (or of this owner's spot) handled later takes nothing.
        if (reversalMarks.appealReversedForCase(caseId)) {
            return;
        }
        String action = event.resolutionAction();
        boolean spotRejection = ModerationDecisionReversedEvent.TARGET_PARKING_SPOT.equals(event.targetType())
                && ("REJECT".equals(action) || "MARK_RISKY".equals(action));
        if (spotRejection && rejectedWithoutACharge(user, event.targetId())) {
            // C17: nothing was taken, and no mark is left that could swallow a later penalty.
            log.info("Accepted appeal of case {}: spot {} was rejected without a charge; nothing to give back",
                    caseId, event.targetId());
            return;
        }
        UUID markedSpot = ModerationDecisionReversedEvent.TARGET_PARKING_SPOT.equals(event.targetType())
                ? event.targetId() : null;
        reversalMarks.recordAppealReversal(caseId, user, event.targetType(), markedSpot, event.eventId(),
                clock.instant());
        if (spotRejection) {
            refundSpotRejection(user, event.targetId(), caseId, event.eventId());
        } else if (ModerationDecisionReversedEvent.TARGET_USER.equals(event.targetType())
                && ModerationCaseResolvedEvent.ACTION_DEDUCT_POINTS.equals(action)) {
            List<PointTransaction> deductions = pointTransactions.findUnreversedDeductionsForCase(user, caseId);
            if (!deductions.isEmpty()) {
                deductions.forEach(deduction -> refundPoints(deduction, caseId, event.eventId()));
            } else if (decidedBeforeTheLedger(event) && event.caseReason() != null) {
                // Decided before cases were recorded: the rule's amount for the case reason.
                PenaltyRule rule = penalty(penaltyRuleKeyFor(event.caseReason()));
                applyPoints(user, REFUND_KEY_PREFIX + "case:" + caseId + ":points", rule.sourceType(),
                        PointDirection.EARNED, rule.points(), event.eventId(), null, caseId, null);
            } else {
                log.info("Accepted appeal of case {} finds no recorded deduction; the penalty, if it comes, "
                        + "takes nothing (caseResolvedAt={}, caseReason={})", caseId, event.caseResolvedAt(),
                        event.caseReason());
            }
        } else if (ModerationDecisionReversedEvent.TARGET_USER.equals(event.targetType())
                && ModerationCaseResolvedEvent.ACTION_REDUCE_TRUST.equals(action)) {
            Optional<TrustAdjustment> loss =
                    trustAdjustments.findOriginalForCase(user, caseId, TrustRuleKeys.MODERATION_PENALTY);
            if (loss.isPresent() || decidedBeforeTheLedger(event)) {
                refundTrust(user, loss, TrustRuleKeys.MODERATION_PENALTY, legacyModerationRefundKey(caseId),
                        event.eventId(), caseId, null);
            } else {
                log.info("Accepted appeal of case {} finds no recorded trust loss; the penalty, if it comes, "
                        + "takes nothing (caseResolvedAt={})", caseId, event.caseResolvedAt());
            }
        }
    }

    /**
     * Whether the spot's rejection is done without having cost the owner anything (C17: rejected
     * before it was published): its per-spot row is complete and the ledger holds no penalty row.
     * Takes the spot's row lock after the owner fence, in the order erasure takes them, and reads the
     * ledger only under that lock: a penalty charged by a concurrent transaction that held the lock
     * is then seen, so the appeal gives it back instead of taking it for an uncharged rejection.
     */
    private boolean rejectedWithoutACharge(UUID owner, UUID spotId) {
        if (spotId == null) {
            return false;
        }
        boolean rowComplete = spotRejections.lockForUpdate(spotId, clock.instant()).penalisedAt() != null;
        PenaltyRule rule = penalty(RewardRuleKeys.REJECTED_OWNER);
        return rowComplete && !pointTransactions.existsForSpot(owner, spotId, rule.sourceType());
    }

    /**
     * Whether the reversed decision is known to be older than the trust ledger (C16): its
     * {@code caseResolvedAt} is before the moment the ledger migration ran. An older producer omits
     * the time, and then it is not known.
     */
    private boolean decidedBeforeTheLedger(ModerationDecisionReversedEvent event) {
        Instant decidedAt = event.caseResolvedAt();
        return decidedAt != null && reversalMarks.ledgerStartedAt().map(decidedAt::isBefore).orElse(false);
    }

    /**
     * Gives back the owner's rejection penalty of the spot (points and trust), if one was taken. A
     * points row without a trust row is a penalty older than the trust ledger: the rule's trust amount.
     */
    private void refundSpotRejection(UUID owner, UUID spotId, UUID caseId, UUID causeEventId) {
        if (spotId == null) {
            return;
        }
        PenaltyRule rule = penalty(RewardRuleKeys.REJECTED_OWNER);
        if (!pointTransactions.existsForSpot(owner, spotId, rule.sourceType())) {
            log.info("Accepted appeal of case {} finds no rejection penalty for spot {}", caseId, spotId);
            return;
        }
        pointTransactions.findUnreversedForSpot(owner, spotId, rule.sourceType(), PointDirection.DEDUCTED)
                .forEach(penalty -> refundPoints(penalty, caseId, causeEventId));
        refundTrust(owner, trustAdjustments.findByIdempotencyKey(spotRejectionTrustKey(spotId)),
                TrustRuleKeys.SPOT_REJECTED_OWNER,
                REFUND_KEY_PREFIX + spotRejectionTrustKey(spotId), causeEventId, caseId, spotId);
    }

    /**
     * The claimer took back a mistaken claim: reverses, once per undo event, the rewards of the
     * named claimer's claim (C16): the claimer's latest unreversed claim reward of the spot names the
     * claim event, and only rows of that event are reversed (owner and claimer points, owner trust
     * gain). Without a named claimer nothing is reversed. When the claimer has no such reward the
     * claim was not handled yet: a pending mark makes it earn nothing when it arrives. The refunds
     * and the mark carry the undo event's id, so a redelivery after its inbox row was deleted changes
     * nothing.
     */
    public void handleParkingSpotClaimUndone(ParkingSpotClaimUndoneEvent event) {
        if (!claimEvent(event.eventId(), ParkingSpotClaimUndoneEvent.TYPE)) {
            return;
        }
        UUID spotId = event.spotId();
        if (spotId == null || pointTransactions.existsRefundCausedBy(event.eventId())
                || trustAdjustments.existsByRelatedEventId(event.eventId())
                || reversalMarks.claimUndoRecorded(event.eventId())) {
            return;
        }
        UUID claimer = event.claimerUserId();
        if (claimer == null) {
            log.info("Claim undo {} of spot {} names no claimer; nothing is reversed", event.eventId(), spotId);
            return;
        }
        UUID claimEventId = pointTransactions.findUnreversedForSpot(claimer, spotId,
                        PointSourceType.PARKING_CLAIMED, PointDirection.EARNED).stream()
                .map(PointTransaction::relatedEventId)
                .filter(java.util.Objects::nonNull)
                .findFirst()
                .orElse(null);
        if (claimEventId == null) {
            // The claimer's claim was not handled yet: it earns nothing when it arrives.
            log.info("Claim undo {} finds no claim reward of the claimer for spot {}; the claim, if it comes, "
                    + "earns nothing", event.eventId(), spotId);
            reversalMarks.recordPendingClaimUndo(event.eventId(), spotId, claimer, event.ownerUserId(),
                    event.claimedAt(), clock.instant());
            return;
        }
        Set<UUID> users = new LinkedHashSet<>();
        users.add(claimer);
        if (event.ownerUserId() != null) {
            users.add(event.ownerUserId());
        }
        for (UUID user : users) {
            pointTransactions.findUnreversedForSpot(user, spotId, PointSourceType.PARKING_CLAIMED,
                            PointDirection.EARNED).stream()
                    .filter(reward -> claimEventId.equals(reward.relatedEventId()))
                    .forEach(reward -> refundPoints(reward, null, event.eventId()));
        }
        // A claim older than the trust ledger has no recorded gain; its +1 is left as it is.
        trustAdjustments.findByIdempotencyKey(transactionKey(claimEventId, TrustRuleKeys.SPOT_CLAIMED_OWNER))
                .filter(gain -> !trustAdjustments.isReversed(gain.id()))
                .ifPresent(gain -> applyTrustDelta(gain.userId(), gain.ruleKey(), -gain.deltaApplied(),
                        REFUND_KEY_PREFIX + gain.id(), event.eventId(), null, spotId, gain.id()));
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
                relatedEventId, relatedSpotId, null, null);
    }

    private boolean deduct(UUID userId, String idempotencyKey, PenaltyRule rule,
                           UUID relatedEventId, UUID relatedSpotId) {
        return applyPoints(userId, idempotencyKey, rule.sourceType(), PointDirection.DEDUCTED, rule.points(),
                relatedEventId, relatedSpotId, null, null);
    }

    /**
     * Applies one point change idempotently: skips if the key was already used,
     * otherwise updates progress, writes the ledger entry, and appends the points /
     * level-change outbox events — all in the caller's transaction. Returns whether a ledger
     * entry was written.
     */
    private boolean applyPoints(UUID userId, String idempotencyKey, PointSourceType sourceType,
                                PointDirection direction, long magnitude, UUID relatedEventId, UUID relatedSpotId,
                                UUID relatedCaseId, UUID reversesTransactionId) {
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

        // Every refund key starts with the prefix (C16 refund marker on the emitted events).
        boolean refund = idempotencyKey.startsWith(REFUND_KEY_PREFIX);
        long delta = direction == PointDirection.EARNED ? magnitude : -magnitude;
        progress.applyPoints(delta, levelRuleSet(), now);
        UserLevelProgress saved = progressRepository.save(progress);
        // The total never goes below zero, so a penalty can take less than its rule says.
        long applied = Math.abs(saved.totalPoints() - previousTotal);

        pointTransactions.save(PointTransaction.record(userId, idempotencyKey, sourceType, direction,
                applied, relatedEventId, relatedSpotId, relatedCaseId, reversesTransactionId, now));

        long version = savedVersion(saved.version());
        if (direction == PointDirection.EARNED) {
            outbox.append(PointsEarnedEvent.of(userId, applied, sourceType, saved.totalPoints(),
                    relatedEventId, now, version, refund));
        } else if (applied > 0) {
            outbox.append(PointsDeductedEvent.of(userId, applied, sourceType, saved.totalPoints(),
                    relatedEventId, now, version, refund));
        }

        if (saved.currentLevel() != previousLevel) {
            outbox.append(UserLevelChangedEvent.of(userId, previousLevel, saved.currentLevel(),
                    saved.totalPoints(), now, version));
        }
        return true;
    }

    /**
     * Gives back what one ledger entry changed, as a new entry with its source type, the opposite
     * direction and the amount it actually applied (the total never goes below zero). An entry
     * that changed nothing has nothing to give back. The refund's key and the unique
     * {@code reverses_transaction_id} allow one refund per entry.
     */
    private void refundPoints(PointTransaction original, UUID caseId, UUID causeEventId) {
        if (original.points() == 0) {
            return;
        }
        PointDirection opposite = original.direction() == PointDirection.EARNED
                ? PointDirection.DEDUCTED : PointDirection.EARNED;
        applyPoints(original.userId(), REFUND_KEY_PREFIX + original.id(), original.sourceType(), opposite,
                original.points(), causeEventId, original.relatedSpotId(),
                caseId != null ? caseId : original.relatedCaseId(), original.id());
    }

    /**
     * Gives back a trust loss: the recorded delta when the trust ledger holds it, otherwise (a
     * loss older than the ledger) the rule's amount under {@code legacyKey}. Clamped to 0..100.
     */
    private void refundTrust(UUID userId, Optional<TrustAdjustment> original, String ruleKey, String legacyKey,
                             UUID causeEventId, UUID caseId, UUID spotId) {
        if (original.isPresent()) {
            TrustAdjustment loss = original.get();
            if (!trustAdjustments.isReversed(loss.id())) {
                applyTrustDelta(userId, loss.ruleKey(), -loss.deltaApplied(), REFUND_KEY_PREFIX + loss.id(),
                        causeEventId, caseId, spotId, loss.id());
            }
            return;
        }
        applyTrustDelta(userId, ruleKey, -trustRule(ruleKey).delta(), legacyKey, causeEventId, caseId, spotId,
                null);
    }

    /** Applies a seeded trust rule (see {@link #applyTrustDelta}). */
    private void applyTrustRule(UUID userId, String ruleKey, String idempotencyKey, UUID relatedEventId,
                                UUID relatedCaseId, UUID relatedSpotId) {
        if (userId == null) {
            return;
        }
        applyTrustDelta(userId, ruleKey, trustRule(ruleKey).delta(), idempotencyKey, relatedEventId,
                relatedCaseId, relatedSpotId, null);
    }

    /**
     * Applies a trust change once per {@code idempotencyKey} to the user's trust score (created
     * lazily at the initial 100) and records it in the trust ledger with the delta actually applied.
     * The ledger, not the inbox, makes a redelivered change a no-op. A change the clamp absorbs is
     * recorded with delta 0 and neither saves the score nor emits; a real change saves the aggregate
     * and appends a {@code TrustScoreUpdated} outbox event in the caller's transaction.
     */
    private void applyTrustDelta(UUID userId, String ruleKey, int delta, String idempotencyKey,
                                 UUID relatedEventId, UUID relatedCaseId, UUID relatedSpotId,
                                 UUID reversesAdjustmentId) {
        if (!ownerFence.admitWrite(userId)) {
            return;
        }
        if (trustAdjustments.existsByIdempotencyKey(idempotencyKey)) {
            return;
        }
        Instant now = clock.instant();
        TrustScore trust = trustScores.findByUserId(userId)
                .orElseGet(() -> TrustScore.createDefault(userId, now));
        int previousScore = trust.score();
        if (trust.apply(delta, now)) {
            TrustScore saved = trustScores.save(trust);
            outbox.append(TrustScoreUpdatedEvent.of(userId, previousScore, saved.score(),
                    ruleKey, relatedEventId, now, savedVersion(saved.version()),
                    idempotencyKey.startsWith(REFUND_KEY_PREFIX)));
        }
        trustAdjustments.save(new TrustAdjustment(UUID.randomUUID(), userId, idempotencyKey, ruleKey,
                trust.score() - previousScore, relatedEventId, relatedCaseId, relatedSpotId,
                reversesAdjustmentId, now));
    }

    private TrustRule trustRule(String ruleKey) {
        return trustRules.findByRuleKey(ruleKey)
                .orElseThrow(() -> new GamificationException(GamificationErrorCode.RULE_NOT_CONFIGURED,
                        "Missing trust rule: " + ruleKey));
    }

    private static String spotRejectionTrustKey(UUID spotId) {
        return "spot:" + spotId + ":" + TrustRuleKeys.SPOT_REJECTED_OWNER;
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
