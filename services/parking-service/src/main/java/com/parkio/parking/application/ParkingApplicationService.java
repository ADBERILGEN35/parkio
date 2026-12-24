package com.parkio.parking.application;

import com.parkio.parking.application.command.CreateSpotCommand;
import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.application.exposure.GeographyDistanceMeters;
import com.parkio.parking.application.outcome.OutcomeEvaluationIdentity;
import com.parkio.parking.application.outcome.OutcomeEvaluationTriggerRequest;
import com.parkio.parking.application.port.MediaAccessPort;
import com.parkio.parking.application.port.MediaReadinessPort;
import com.parkio.parking.application.port.ModerationMetricsPort;
import com.parkio.parking.application.port.ModerationMetricsPort.FailurePath;
import com.parkio.parking.application.port.OutcomeEvaluationTriggerPort;
import com.parkio.parking.application.port.OutboxEventAppender;
import com.parkio.parking.application.port.ParkingOwnerFence;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.application.port.ParkingSpotSearchLogRepository;
import com.parkio.parking.application.port.ParkingSpotStatusHistoryRepository;
import com.parkio.parking.application.port.ParkingSpotVerificationRepository;
import com.parkio.parking.application.port.ParkingSpotViewLogRepository;
import com.parkio.parking.application.result.AiValidationApplyOutcome;
import com.parkio.parking.application.result.SpotMediaAccess;
import com.parkio.parking.application.result.SpotReviewQueueItem;
import com.parkio.parking.application.result.SpotView;
import com.parkio.parking.domain.ModerationPolicy;
import com.parkio.parking.domain.ParkingSession;
import com.parkio.parking.domain.ParkingSessionStatus;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotRejection;
import com.parkio.parking.domain.ParkingSpotSearchLog;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.ParkingSpotStatusHistory;
import com.parkio.parking.domain.ParkingSpotVerification;
import com.parkio.parking.domain.ParkingSpotViewLog;
import com.parkio.parking.domain.ParkingSource;
import com.parkio.parking.domain.RejectionReasonCatalog;
import com.parkio.parking.domain.RejectionReasonCode;
import com.parkio.parking.domain.RejectionSource;
import com.parkio.parking.domain.VerificationResult;
import com.parkio.parking.domain.event.ParkingSpotActivatedEvent;
import com.parkio.parking.domain.event.ParkingSpotClaimUndoneEvent;
import com.parkio.parking.domain.event.ParkingSpotClaimedEvent;
import com.parkio.parking.domain.event.ParkingSpotCreatedEvent;
import com.parkio.parking.domain.event.ParkingSpotExpiredEvent;
import com.parkio.parking.domain.event.ParkingSpotMarkedFilledEvent;
import com.parkio.parking.domain.event.ParkingSpotModerationRetryRequestedEvent;
import com.parkio.parking.domain.event.ParkingSpotRejectionAppliedEvent;
import com.parkio.parking.domain.event.ParkingSpotReviewFailedEvent;
import com.parkio.parking.domain.event.ParkingSpotVerifiedEvent;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.event.Level;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Parking-spot use cases: creation, verification, claiming, lazy expiration, owner
 * lookups and nearby search. Depends only on domain types and ports; persistence,
 * PostGIS and Kafka concerns sit behind the ports in infrastructure (ai-context/01).
 *
 * <p>This service owns the spot lifecycle only — never media storage, user
 * profiles, gamification or notifications (ai-context/03). It references media by
 * {@code mediaId}; the single cross-service touchpoint is {@link MediaAccessPort},
 * used to mediate signed photo URLs for spots the requester is allowed to see.
 */
@Service
@Transactional
public class ParkingApplicationService {

    private static final Logger log = LoggerFactory.getLogger(ParkingApplicationService.class);

    /**
     * A nearby search is not logged again when the same user searched within
     * {@link #REPEAT_SEARCH_DISTANCE_METERS} of its center, with at least its radius, during this
     * window (#669). A map left open refetches every 30 s, and would otherwise store the user's
     * location twice a minute; a new search area, a larger radius, or the same search after the
     * window, is still logged.
     */
    static final Duration REPEAT_SEARCH_WINDOW = Duration.ofMinutes(5);

    /** Centers this close count as the same search area for {@link #REPEAT_SEARCH_WINDOW}. */
    static final int REPEAT_SEARCH_DISTANCE_METERS = 100;

    /**
     * Processing-duration outcome for a verdict (AI result or moderator decision) that arrives
     * after the spot already ended in {@code REVIEW_FAILED}; it is ignored, never applied.
     */
    static final String OUTCOME_REVIEW_ALREADY_FAILED = "REVIEW_ALREADY_FAILED";

    /**
     * Processing-duration outcome for a review-queue decision (#808) about a spot that is not in
     * {@code PENDING_REVIEW}: the queue lists only those, so the decision is ignored.
     */
    static final String OUTCOME_NOT_IN_REVIEW = "NOT_IN_REVIEW";

    /**
     * Processing-duration outcome for a review-queue decision (#808) about a spot this service
     * does not know (never created here, or erased since): it is ignored instead of being retried
     * into the dead-letter topic.
     */
    static final String OUTCOME_UNKNOWN_SPOT = "UNKNOWN_SPOT";

    /**
     * Processing-duration outcome for a moderator decision about a spot the deciding moderator
     * submitted (#808): moderation-service refuses those, so one reaching this service is ignored
     * and never publishes the spot, which would earn its owner the upload reward.
     */
    static final String OUTCOME_OWN_SPOT = "OWN_SPOT";

    /**
     * Processing-duration outcome for an AI result that judged a photo the spot does not show: it
     * says nothing about the spot and is ignored.
     */
    static final String OUTCOME_OTHER_PHOTO = "OTHER_PHOTO";

    /**
     * Most spots one review-queue read returns. Only spots younger than
     * {@code max-publishable-age} are listed, so the queue stays far below this.
     */
    static final int REVIEW_QUEUE_LIMIT = 100;

    /** The most spots one my-spots request with a limit may ask for. */
    static final int MAX_MY_SPOTS_LIMIT = 200;

    /**
     * The one state in which a spot does not use up its photo. Its review did not finish in time,
     * it was never published or rewarded, and its owner is invited to share again.
     */
    private static final ParkingSpotStatus PHOTO_FREE_AGAIN = ParkingSpotStatus.REVIEW_FAILED;

    /** The most photo ids one media-usage question may carry. */
    public static final int MAX_MEDIA_USAGE_IDS = 200;

    /** History reason of a claim; an undo re-opens the spot only while this is the spot's latest row. */
    static final String REASON_CLAIMED = "CLAIMED";

    /** History reason of a claim taken back inside the undo window. */
    static final String REASON_CLAIM_UNDONE = "CLAIM_UNDONE";

    /**
     * History reason of a moderator's case rejection confirmed on a published spot after it ended. The
     * spot's status does not change; the row also keeps the confirmation to once per spot.
     */
    static final String REASON_REJECTED_AFTER_END = "MODERATOR_REJECTED_AFTER_END";

    /** History reason of a spot ended, or a claim fixed, because its owner was suspended. */
    static final String REASON_OWNER_SUSPENDED = ParkingSpotExpiredEvent.REASON_OWNER_SUSPENDED;

    /** History reason of a spot its owner took back. */
    static final String REASON_WITHDRAWN_BY_OWNER = ParkingSpotExpiredEvent.REASON_WITHDRAWN_BY_OWNER;

    private final ParkingSpotRepository spots;
    private final ParkingSpotVerificationRepository verifications;
    private final ParkingSpotStatusHistoryRepository statusHistory;
    private final ParkingSpotViewLogRepository viewLogs;
    private final ParkingSpotSearchLogRepository searchLogs;
    private final OutboxEventAppender outbox;
    private final MediaAccessPort mediaAccess;
    private final MediaReadinessPort mediaReadiness;
    private final ParkingSearchSettings searchSettings;
    private final ParkingSessionService parkingSessions;
    private final ModerationPolicy moderationPolicy;
    private final ModerationMetricsPort moderationMetrics;
    private final OutcomeEvaluationTriggerPort outcomeTriggers;
    private final ExposureShadowOrchestrator exposureShadow;
    private final ParkingOwnerFence ownerFence;
    private final AccountErasureHandler accountErasure;
    private final SpotRuleSettings rules;
    /** One transaction per spot of a moderation-timeout or expiry batch, so a spot that fails rolls back alone. */
    private final TransactionTemplate spotTransactions;
    /** A read that gives its connection back when it ends, also where the caller has no transaction. */
    private final TransactionTemplate shortReads;
    private final Clock clock;

    public ParkingApplicationService(ParkingSpotRepository spots,
                                     ParkingSpotVerificationRepository verifications,
                                     ParkingSpotStatusHistoryRepository statusHistory,
                                     ParkingSpotViewLogRepository viewLogs,
                                     ParkingSpotSearchLogRepository searchLogs,
                                     OutboxEventAppender outbox,
                                     MediaAccessPort mediaAccess,
                                     MediaReadinessPort mediaReadiness,
                                     ParkingSearchSettings searchSettings,
                                     ParkingSessionService parkingSessions,
                                     ModerationPolicy moderationPolicy,
                                     ModerationMetricsPort moderationMetrics,
                                     OutcomeEvaluationTriggerPort outcomeTriggers,
                                     ExposureShadowOrchestrator exposureShadow,
                                     ParkingOwnerFence ownerFence,
                                     AccountErasureHandler accountErasure,
                                     SpotRuleSettings rules,
                                     PlatformTransactionManager transactionManager,
                                     Clock clock) {
        this.spots = spots;
        this.verifications = verifications;
        this.statusHistory = statusHistory;
        this.viewLogs = viewLogs;
        this.searchLogs = searchLogs;
        this.outbox = outbox;
        this.mediaAccess = mediaAccess;
        this.mediaReadiness = mediaReadiness;
        this.searchSettings = searchSettings;
        this.parkingSessions = parkingSessions;
        this.moderationPolicy = moderationPolicy;
        this.moderationMetrics = moderationMetrics;
        this.outcomeTriggers = outcomeTriggers;
        this.exposureShadow = exposureShadow;
        this.ownerFence = ownerFence;
        this.accountErasure = accountErasure;
        this.rules = Objects.requireNonNull(rules, "rules");
        this.spotTransactions = new TransactionTemplate(Objects.requireNonNull(transactionManager, "transactionManager"));
        this.spotTransactions.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        this.shortReads = new TransactionTemplate(transactionManager);
        this.shortReads.setReadOnly(true);
        this.clock = clock;
    }

    /**
     * Creates a spot. The referenced media must already be {@code READY} in
     * media-service (uploaded, scanned clean) — this is checked first and fails closed
     * (no spot is persisted if the media is not ready or media-service is unreachable).
     * Illegal/risky submissions are also rejected without persisting.
     *
     * <p>Both steps run in the caller's transaction. A request handler calls
     * {@link #checkSpotPhoto} before it opens one and {@link #submitSpot} inside it.
     */
    public ParkingSpot createSpot(CreateSpotCommand command) {
        return submitSpot(command, checkSpotPhoto(command.ownerUserId(), command.mediaId()));
    }

    /**
     * Asks media-service whether the photo may become a spot of this owner, and fails closed.
     * Without a transaction: media-service can take seconds to answer, and a request that waits
     * for it must not hold one of the few pooled database connections.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public CheckedSpotPhoto checkSpotPhoto(UUID ownerUserId, UUID mediaId) {
        // A photo that a spot of this owner uses up was checked when that spot was made. Such a
        // request is a replay, answered from its stored response, or submitSpot refuses it:
        // neither depends on media-service.
        // Read in a transaction: a query run without one keeps its connection until this method
        // returns, which is for as long as media-service takes.
        boolean usedUpByOwner = Boolean.TRUE.equals(shortReads.execute(status ->
                spots.findByOwnerUserIdAndMediaId(ownerUserId, mediaId)
                        .filter(spot -> spot.status() != PHOTO_FREE_AGAIN)
                        .isPresent()));
        if (!usedUpByOwner) {
            mediaReadiness.ensureMediaReady(mediaId, ownerUserId);
        }
        return new CheckedSpotPhoto(ownerUserId, mediaId);
    }

    /** Proof that {@link #checkSpotPhoto} accepted a photo for an owner; nothing else makes one. */
    public static final class CheckedSpotPhoto {
        private final UUID ownerUserId;
        private final UUID mediaId;

        private CheckedSpotPhoto(UUID ownerUserId, UUID mediaId) {
            this.ownerUserId = ownerUserId;
            this.mediaId = mediaId;
        }
    }

    /**
     * {@link #createSpot} after the photo check. One photo makes one spot, whatever became of that
     * spot, unless its review failed: a request for a photo that a spot uses up is refused and
     * writes nothing, so a photo cannot be published or rewarded twice. A request repeated with its
     * idempotency key does not get here; it is answered with its stored response.
     */
    public ParkingSpot submitSpot(CreateSpotCommand command, CheckedSpotPhoto photo) {
        if (!command.ownerUserId().equals(photo.ownerUserId) || !command.mediaId().equals(photo.mediaId)) {
            throw new IllegalArgumentException("The photo check is for another owner or photo.");
        }
        if (!ownerFence.admitWrite(command.ownerUserId())) {
            throw new ParkingException(
                    ParkingErrorCode.FORBIDDEN, "This account cannot create parking spots.");
        }
        // Requests for one photo take turns here, so the lookup sees a spot another request has
        // just committed.
        spots.lockMediaForSpotCreation(command.mediaId());
        if (spots.existsByMediaIdAndStatusNot(command.mediaId(), PHOTO_FREE_AGAIN)) {
            throw new ParkingException(ParkingErrorCode.MEDIA_ALREADY_USED,
                    "This photo was already used in another listing. Take a new photo for a new listing.");
        }
        Instant now = clock.instant();
        ParkingSpot spot = ParkingSpot.create(
                command.ownerUserId(), command.mediaId(), command.latitude(), command.longitude(),
                command.addressText(), command.description(), command.manualLocationEdited(),
                command.suitableVehicleTypes(), command.parkingContext(), command.legalStatus(),
                command.violationReasons(), now, moderationPolicy);
        ParkingSpot saved = spots.save(spot);
        recordHistory(saved, null, "CREATED", now);
        outbox.append(ParkingSpotCreatedEvent.of(saved, now));
        log.info("Spot lifecycle transition spotId={} from=null to={} reason=CREATED "
                        + "moderationDeadlineAt={} attempt=0",
                saved.id(), saved.status(), saved.moderationDeadlineAt());
        return saved;
    }

    /** Opens a spot detail view, hiding non-public spots from unrelated users. */
    public ParkingSpot getSpotForViewer(UUID spotId, UUID viewerUserId, boolean canModerate) {
        return viewSpot(spotId, viewerUserId, canModerate).spot();
    }

    /**
     * Opens a spot detail view. The owner and a moderator see any spot; everyone else a listed one,
     * and the driver who claimed a spot sees it taken, with the link to their parking record. Anything
     * else answers {@code SPOT_NOT_FOUND}, like an unknown id.
     */
    public SpotView viewSpot(UUID spotId, UUID viewerUserId, boolean canModerate) {
        ParkingSpot spot = requireSpot(spotId);
        Instant now = clock.instant();
        ParkingSession claim = null;
        if (spot.isOwnedBy(viewerUserId) || canModerate) {
            expireIfElapsed(spot, now);
        } else if (!spot.isVisibleForSearch(now, rules.singleReportHides())) {
            // An elapsed spot is not visible, and this refusal would roll its expiry back.
            claim = claimOf(spot, viewerUserId)
                    .orElseThrow(() -> new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND));
        }
        if (viewerUserId != null && ownerFence.admitWrite(viewerUserId)) {
            viewLogs.save(ParkingSpotViewLog.record(spotId, viewerUserId, clock.instant()));
        }
        if (claim != null) {
            return new SpotView(spot, null, claim.getId(),
                    claim.isClaimUndoableAt(now) ? claim.getClaimUndoUntil() : null);
        }
        return publicView(spot);
    }

    /**
     * {@code spot} as any caller who may see it sees it: with its community warning, if any. Without a
     * transaction: it reads nothing, and a search asks it for every spot it found, which took a connection each.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public SpotView publicView(ParkingSpot spot) {
        return new SpotView(spot, spot.communityWarning(clock.instant(), rules.singleReportHides()), null, null);
    }

    /**
     * The caller's record of the claim that filled a taken spot; empty for anyone else. A cancelled record
     * (taken back, or given up) is no longer that claim's: once someone else takes the spot, a driver who
     * claimed and undid sees what any other driver sees. A spot stays taken by the claim that filled it,
     * so the caller's newest record, if it was not cancelled, is that claim's.
     */
    private Optional<ParkingSession> claimOf(ParkingSpot spot, UUID userId) {
        if (userId == null || spot.status() != ParkingSpotStatus.FILLED) {
            return Optional.empty();
        }
        return parkingSessions.findCommunityClaim(spot.id(), userId)
                .filter(record -> record.getStatus() != ParkingSessionStatus.CANCELLED);
    }

    /**
     * Issues a short-lived signed URL for the photo of a spot the requester may
     * see. The owner can always access their own spot's photo; a moderator can access
     * the photo of any spot, as with the spot detail: the review queue (#808), reports and
     * appeals are all about spots that are hidden from everyone else, and the photo is their
     * evidence; everyone else only while the spot is publicly visible (ACTIVE/VERIFIED, not
     * expired, not illegal/risky — the same rule as nearby search). For them hidden, rejected,
     * filled or expired spots answer {@code SPOT_NOT_FOUND} (404) so spot ids cannot be
     * probed/enumerated.
     *
     * <p>Without a transaction: the spot is read on a connection that is back in the pool
     * before media-service is asked, which can take seconds. Visibility is evaluated against
     * the clock; nothing is written.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public SpotMediaAccess getSpotMediaAccessUrl(UUID spotId, UUID requesterUserId) {
        return getSpotMediaAccessUrl(spotId, requesterUserId, false, MediaAccessPort.Variant.ORIGINAL);
    }

    /** As {@link #getSpotMediaAccessUrl(UUID, UUID)}, for a requester who may hold a moderator role. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public SpotMediaAccess getSpotMediaAccessUrl(UUID spotId, UUID requesterUserId, boolean canModerate) {
        return getSpotMediaAccessUrl(spotId, requesterUserId, canModerate, MediaAccessPort.Variant.ORIGINAL);
    }

    /** As {@link #getSpotMediaAccessUrl(UUID, UUID, boolean)}, for the {@code variant} copy of the photo. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public SpotMediaAccess getSpotMediaAccessUrl(UUID spotId, UUID requesterUserId, boolean canModerate,
                                                 MediaAccessPort.Variant variant) {
        ParkingSpot spot = requireSpot(spotId);
        Instant now = clock.instant();
        if (!spot.isOwnedBy(requesterUserId) && !canModerate
                && !spot.isVisibleForSearch(now, rules.singleReportHides())
                // Read in a transaction: media-service is asked below, and may take seconds.
                && Boolean.FALSE.equals(shortReads.execute(status -> claimOf(spot, requesterUserId).isPresent()))) {
            throw new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND);
        }
        if (spot.mediaId() == null) {
            // The closed spot of an erased owner keeps no photo.
            throw new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND);
        }
        MediaAccessPort.MediaAccessGrant grant =
                mediaAccess.requestAccessUrl(spot.mediaId(), requesterUserId, variant);
        return new SpotMediaAccess(spot.id(), grant.mediaId(), grant.accessUrl(), grant.expiresAt(),
                grant.variant());
    }

    /**
     * The moderation review queue (#808): spots waiting for a human decision, oldest
     * submission first, each with the moment its report stops being publishable and, read at the
     * same instant of the server clock, whether an approval is too late and how many seconds are
     * left for one. Moderator only. Spots already past that age are left out: no decision could
     * publish them any more, and the moderation timeout job fails them on its next run.
     */
    @Transactional(readOnly = true)
    public List<SpotReviewQueueItem> listSpotsAwaitingReview(UUID requesterUserId, boolean canModerate) {
        if (!canModerate) {
            throw new ParkingException(ParkingErrorCode.FORBIDDEN, "Moderator or admin role required.");
        }
        Instant now = clock.instant();
        return spots.findAwaitingReview(moderationPolicy.unpublishableCreatedAtOrBefore(now), REVIEW_QUEUE_LIMIT)
                .stream()
                .filter(spot -> !spot.isPastPublishableAge(now, moderationPolicy))
                .map(spot -> SpotReviewQueueItem.at(
                        spot, moderationPolicy, spot.isOwnedBy(requesterUserId), now))
                .toList();
    }

    /**
     * Whether {@code userId} submitted the spot (#808). moderation-service asks before it records a
     * review-queue decision, or a decision on a spot case that does not carry the owner's id,
     * because a moderator may not decide on a spot they submitted. Only the yes or no leaves this
     * service, never the owner id.
     *
     * @throws ParkingException {@code SPOT_NOT_FOUND} when this service does not know the spot
     */
    @Transactional(readOnly = true)
    public boolean isSpotSubmittedBy(UUID spotId, UUID userId) {
        return requireSpot(spotId).isOwnedBy(userId);
    }

    /**
     * The owner's spots, newest first: all of them without a limit, as before the parameter
     * existed, and with one only the newest {@code limit}.
     */
    @Transactional(readOnly = true)
    public List<ParkingSpot> listMySpots(UUID ownerUserId, Integer limit) {
        if (limit == null) {
            return spots.findByOwnerUserId(ownerUserId);
        }
        if (limit < 1 || limit > MAX_MY_SPOTS_LIMIT) {
            throw new IllegalArgumentException("limit must be between 1 and " + MAX_MY_SPOTS_LIMIT);
        }
        return spots.findNewestByOwnerUserId(ownerUserId, limit);
    }

    public ParkingSpot getMySpot(UUID ownerUserId, UUID spotId) {
        ParkingSpot spot = requireSpot(spotId);
        if (!spot.isOwnedBy(ownerUserId)) {
            // Don't reveal the existence of another user's spot here.
            throw new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND);
        }
        expireIfElapsed(spot, clock.instant());
        return spot;
    }

    /**
     * Ends the caller's own spot before its time, while it waits for its review or is published and nobody
     * has taken it. It expires with the end reason {@code WITHDRAWN_BY_OWNER}: from then on it and its photo
     * exist for its owner and moderators only, and a photo check or approval that answers later changes
     * nothing. Points already given stay, and the photo stays used. A repeat answers the spot as it is.
     *
     * <p>The spot is locked before it is read, as a claim locks it, so of a withdrawal and a claim at the
     * same moment the second one finds what the first one did.
     */
    public ParkingSpot withdrawSpot(UUID spotId, UUID ownerUserId) {
        if (!ownerFence.admitWrite(ownerUserId)) {
            throw new ParkingException(
                    ParkingErrorCode.FORBIDDEN, "This account cannot withdraw parking spots.");
        }
        ParkingSpot spot = spots.lockById(spotId)
                .filter(found -> found.isOwnedBy(ownerUserId))
                // Another user's spot answers like an unknown id.
                .orElseThrow(() -> new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND));
        Instant now = clock.instant();
        ParkingSpotStatus previous = spot.status();
        if (!spot.withdraw(now)) {
            return spot;
        }
        ParkingSpot saved = spots.save(spot);
        recordHistory(saved, previous, REASON_WITHDRAWN_BY_OWNER, now);
        outbox.append(ParkingSpotExpiredEvent.of(saved, previous, now, REASON_WITHDRAWN_BY_OWNER));
        log.info("Spot lifecycle transition spotId={} transition={}->{} reason={}",
                saved.id(), previous, saved.status(), REASON_WITHDRAWN_BY_OWNER);
        return saved;
    }

    /** Applies a verification/report from a non-owner who has not verified before. */
    public ParkingSpot verifySpot(UUID spotId, UUID verifierUserId, VerificationResult result) {
        if (!ownerFence.admitWrite(verifierUserId)) {
            throw new ParkingException(
                    ParkingErrorCode.FORBIDDEN, "This account cannot verify parking spots.");
        }
        ParkingSpot spot = requireKnownTo(requireSpot(spotId), verifierUserId);
        Instant now = clock.instant();
        if (hasElapsed(spot, now)) {
            throw new ParkingException(ParkingErrorCode.SPOT_EXPIRED, "Spot has expired.");
        }
        if (spot.isOwnedBy(verifierUserId)) {
            throw new ParkingException(ParkingErrorCode.OWNER_CANNOT_VERIFY,
                    "The owner cannot verify their own spot.");
        }
        if (verifications.existsBySpotIdAndVerifierUserId(spotId, verifierUserId)) {
            throw new ParkingException(ParkingErrorCode.ALREADY_VERIFIED, "You have already verified this spot.");
        }

        ParkingSpotStatus previous = spot.status();
        spot.verify(verifierUserId, result, now);
        ParkingSpotVerification verification = verifications.save(ParkingSpotVerification.record(spotId, verifierUserId, result, now));
        ParkingSpot saved = spots.save(spot);

        if (saved.status() != previous) {
            ParkingSpotStatusHistory history = recordHistory(saved, previous, "VERIFICATION_" + result.name(), now);
            enqueueOutcomeHistoryTrigger(saved, history);
        }
        enqueueOutcomeVerificationTrigger(saved, verification);
        emitVerificationEvent(saved, verifierUserId, result, previous, now);
        return saved;
    }

    /**
     * The spot, unless it is hidden from {@code userId}: for anyone but its owner a spot that was never
     * public, that moderation or the community hid, or that its owner withdrew answers
     * {@code SPOT_NOT_FOUND}, exactly like an unknown id. A spot that was public and has ended otherwise
     * keeps the answers that say so.
     */
    private ParkingSpot requireKnownTo(ParkingSpot spot, UUID userId) {
        if (!spot.isOwnedBy(userId) && spot.isHiddenFromOthers(rules.singleReportHides())) {
            throw new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND);
        }
        return spot;
    }

    /** A non-owner claims a listed spot, marking it filled. */
    public ParkingSpot claimSpot(UUID spotId, UUID claimerUserId) {
        return claimSpotWithRecord(spotId, claimerUserId).spot();
    }

    /**
     * A non-owner claims a listed spot, marking it filled and starting the claimer's COMMUNITY parking
     * record. The answer links that record and says until when ending it re-opens the spot: the
     * undo window from now, never past the spot's own expiry.
     *
     * <p>The spot is locked before it is read, so of two drivers who claim it at once the second finds it
     * taken, and one who comes after its owner's withdrawal finds nothing. The clock is read under the lock:
     * a claim that had to wait past the spot's expiry comes too late.
     */
    public SpotView claimSpotWithRecord(UUID spotId, UUID claimerUserId) {
        if (!ownerFence.admitWrite(claimerUserId)) {
            throw new ParkingException(
                    ParkingErrorCode.FORBIDDEN, "This account cannot claim parking spots.");
        }
        ParkingSpot spot = requireKnownTo(spots.lockById(spotId)
                .orElseThrow(() -> new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND)), claimerUserId);
        // PostgreSQL keeps microseconds: the claim's instant is cut to them here, so the stored record, the
        // answer, ParkingSpotClaimed and a later ParkingSpotClaimUndone (read back from the record) name
        // the same instant.
        Instant now = clock.instant().truncatedTo(ChronoUnit.MICROS);
        if (hasElapsed(spot, now)) {
            throw new ParkingException(ParkingErrorCode.SPOT_EXPIRED, "Spot has expired.");
        }
        if (spot.isOwnedBy(claimerUserId)) {
            throw new ParkingException(ParkingErrorCode.OWNER_CANNOT_CLAIM,
                    "The owner cannot claim their own spot.");
        }

        ParkingSpotStatus previous = spot.status();
        spot.claim(claimerUserId, now, rules.singleReportHides());
        Instant undoableUntil = null;
        if (rules.claimUndoEnabled()) {
            Instant windowEnd = now.plus(rules.claimUndoWindow());
            undoableUntil = spot.expiresAt() != null && spot.expiresAt().isBefore(windowEnd)
                    ? spot.expiresAt()
                    : windowEnd;
        }
        ParkingSession session = parkingSessions.startCommunityClaimSession(
                claimerUserId,
                spot.id(),
                spot.latitude(),
                spot.longitude(),
                undoableUntil,
                now);
        log.info("Community claim prepared spotId={} sessionId={} parkingSource={}",
                spot.id(), session.getId(), session.getParkingSource());
        ParkingSpot saved = spots.save(spot);
        ParkingSpotStatusHistory history = recordHistory(saved, previous, REASON_CLAIMED, now);
        enqueueOutcomeHistoryTrigger(saved, history);
        outbox.append(ParkingSpotClaimedEvent.of(saved, claimerUserId, now));
        return new SpotView(saved, null, session.getId(), session.getClaimUndoUntil());
    }

    /**
     * Cancels the caller's parking record. Cancelling the record of a claim inside its undo window takes
     * the claim back: the spot is listed again with its original expiry, provided its lifetime has not
     * ended and nothing else happened to it since the claim, and {@code ParkingSpotClaimUndone} is
     * emitted once. The answer says which happened.
     *
     * <p>Two cancels at once: the record's version lets one through; the other fails before anything is
     * written. The spot is locked while it is re-opened, so a moderator's rejection or a suspension
     * recorded on it meanwhile keeps it taken.
     */
    public ParkingSession cancelParkingSession(UUID userId, UUID sessionId) {
        return takeClaimBackIfUndoable(parkingSessions.cancelSession(userId, sessionId));
    }

    /**
     * Ends the caller's parking record ("I left"). Inside the undo window of a claim that is giving the spot
     * back: the record is cancelled and everything happens as in {@link #cancelParkingSession}, otherwise a
     * driver could take a spot, end the record at once and keep the reward and the spot off the map.
     */
    public ParkingSession completeParkingSession(UUID userId, UUID sessionId) {
        if (!rules.claimUndoEnabled()) {
            return parkingSessions.completeSession(userId, sessionId);
        }
        return takeClaimBackIfUndoable(parkingSessions.completeOrCancelUndoableClaim(userId, sessionId));
    }

    private ParkingSession takeClaimBackIfUndoable(ParkingSession ended) {
        if (!rules.claimUndoEnabled() || !ended.cancelledInsideClaimUndoWindow()) {
            return ended;
        }
        Instant now = ended.getEndedAt();
        return reopenClaimedSpot(ended, now)
                ? parkingSessions.recordClaimUndone(ended, now)
                : ended;
    }

    private boolean reopenClaimedSpot(ParkingSession cancelled, Instant now) {
        Optional<ParkingSpot> locked = spots.lockById(cancelled.getCommunitySpotId());
        if (locked.isEmpty()) {
            return false;
        }
        ParkingSpot spot = locked.get();
        // While the claim's record was active nothing but this claim could fill the spot, so its latest
        // CLAIMED row is this claim; any later row (a confirmed rejection, a suspension) keeps it taken.
        Optional<ParkingSpotStatusHistory> latest = statusHistory.findLatest(spot.id());
        if (latest.isEmpty() || !REASON_CLAIMED.equals(latest.get().reason())
                || !spot.undoClaim(latest.get().previousStatus(), now)) {
            log.info("Claim not taken back spotId={} sessionId={} status={}",
                    spot.id(), cancelled.getId(), spot.status());
            return false;
        }
        ParkingSpot saved = spots.save(spot);
        recordHistory(saved, ParkingSpotStatus.FILLED, REASON_CLAIM_UNDONE, now);
        outcomeTriggers.withdrawClaim(saved.id(), latest.get().id(), now);
        outbox.append(ParkingSpotClaimUndoneEvent.of(saved.id(), saved.ownerUserId(), cancelled.getUserId(),
                cancelled.getStartedAt(), now));
        log.info("Claim taken back spotId={} sessionId={} status={} expiresAt={}",
                saved.id(), cancelled.getId(), saved.status(), saved.expiresAt());
        return true;
    }

    /**
     * Applies an authoritative moderation rejection without emitting a community
     * rejection event, preventing a parking-to-moderation event loop.
     *
     * @param occurredAt when the moderator decided; older than the spot's current decision
     *                   watermark means an out-of-order delivery and is ignored
     */
    public void rejectSpotByModerator(UUID spotId, UUID moderationRequestId, Instant occurredAt) {
        rejectSpotByModerator(spotId, moderationRequestId, occurredAt, null, null);
    }

    public void rejectSpotByModerator(
            UUID spotId,
            UUID moderationRequestId,
            Instant occurredAt,
            UUID moderatorUserId,
            String resolutionNote) {
        applyModeratorDecision(spotId, moderationRequestId, occurredAt, false, moderatorUserId, resolutionNote, false);
    }

    /**
     * Publishes a spot on an explicit moderator approval — the human exit from
     * {@code PENDING_REVIEW}. Without this path a spot the AI was unsure about could never
     * become visible no matter what a moderator decided. An approval at or past
     * {@code max-publishable-age} fails the spot as stale instead, and a decision for a spot
     * whose review already failed is logged and ignored.
     */
    public void approveSpotByModerator(UUID spotId, UUID moderationRequestId, Instant occurredAt) {
        approveSpotByModerator(spotId, moderationRequestId, occurredAt, null);
    }

    /**
     * {@link #approveSpotByModerator(UUID, UUID, Instant)} with the approving moderator, when the
     * event names one: an approval by the moderator who submitted the spot is ignored (#808).
     */
    public void approveSpotByModerator(
            UUID spotId, UUID moderationRequestId, Instant occurredAt, UUID moderatorUserId) {
        applyModeratorDecision(spotId, moderationRequestId, occurredAt, true, moderatorUserId, null, false);
    }

    /**
     * Applies an approval made in the moderation review queue (#808). The queue lists only spots
     * waiting in {@code PENDING_REVIEW}, so the approval publishes a spot only from that state,
     * with the same {@code max-publishable-age} check as {@link #approveSpotByModerator}. A queue
     * decision about a spot in any other state (still waiting for the AI check, published,
     * rejected) or about a spot this service does not know is logged and ignored. It is settled
     * here, so the consumer acknowledges it instead of retrying it into the dead-letter topic.
     */
    public void approveSpotFromReviewQueue(UUID spotId, UUID moderationRequestId, Instant occurredAt) {
        approveSpotFromReviewQueue(spotId, moderationRequestId, occurredAt, null);
    }

    /**
     * {@link #approveSpotFromReviewQueue(UUID, UUID, Instant)} with the approving moderator, when
     * the event names one: an approval by the moderator who submitted the spot is ignored.
     */
    public void approveSpotFromReviewQueue(
            UUID spotId, UUID moderationRequestId, Instant occurredAt, UUID moderatorUserId) {
        applyModeratorDecision(spotId, moderationRequestId, occurredAt, true, moderatorUserId, null, true);
    }

    /** The rejection counterpart of {@link #approveSpotFromReviewQueue}. */
    public void rejectSpotFromReviewQueue(
            UUID spotId, UUID moderationRequestId, Instant occurredAt, UUID moderatorUserId) {
        applyModeratorDecision(spotId, moderationRequestId, occurredAt, false, moderatorUserId, null, true);
    }

    private void applyModeratorDecision(UUID spotId, UUID moderationRequestId, Instant occurredAt, boolean approve) {
        applyModeratorDecision(spotId, moderationRequestId, occurredAt, approve, null, null, false);
    }

    private void applyModeratorDecision(
            UUID spotId,
            UUID moderationRequestId,
            Instant occurredAt,
            boolean approve,
            UUID moderatorUserId,
            String resolutionNote,
            boolean fromReviewQueue) {
        long startedNanos = System.nanoTime();
        // Late moderator events for an erased moderator must not persist rejected_by = U.
        // An approval stores nothing about the moderator, so it still applies.
        // Inbox claim happens in the Kafka consumer before this method runs.
        if (!approve && moderatorUserId != null && !ownerFence.admitWrite(moderatorUserId)) {
            log.info("Ignoring moderator decision from erased moderator spotId={} "
                            + "moderationRequestId={} moderatorUserId={}",
                    spotId, moderationRequestId, moderatorUserId);
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "ERASED_ACTOR");
            return;
        }
        // A rejection locks the spot, so it and a claim being taken back meanwhile apply one after the other.
        Optional<ParkingSpot> found = approve ? spots.findById(spotId) : spots.lockById(spotId);
        if (found.isEmpty() && fromReviewQueue) {
            log.info("Ignoring review-queue decision for an unknown spot spotId={} moderationRequestId={}",
                    spotId, moderationRequestId);
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), OUTCOME_UNKNOWN_SPOT);
            return;
        }
        ParkingSpot spot = found.orElseThrow(() -> new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND));
        Instant now = clock.instant();
        ParkingSpotStatus previous = spot.status();
        String reason = approve ? "MODERATOR_APPROVED" : "MODERATOR_REJECTED";

        if (moderatorUserId != null && spot.isOwnedBy(moderatorUserId)) {
            // A moderator never decides on a spot they submitted (#808): moderation-service refuses
            // the decision, so this is a backstop. Publishing the spot here would earn its owner the
            // upload reward through ParkingSpotActivated.
            log.warn("Ignoring a moderator decision about the moderator's own spot spotId={} "
                            + "moderationRequestId={} transition={}",
                    spotId, moderationRequestId, reason);
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), OUTCOME_OWN_SPOT);
            return;
        }
        if (previous == ParkingSpotStatus.REVIEW_FAILED) {
            // The review already ended (typically at max-publishable-age); a late decision is
            // settled here, so the consumer acknowledges it and its inbox row stays claimed.
            log.info("Ignoring moderator decision for a spot whose review already failed spotId={} "
                            + "moderationRequestId={} transition={} occurredAt={} decidedAt={}",
                    spotId, moderationRequestId, reason, occurredAt, spot.moderationDecidedAt());
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), OUTCOME_REVIEW_ALREADY_FAILED);
            return;
        }
        if (spot.isStaleModerationEvent(occurredAt)) {
            log.info("Ignoring stale moderator decision spotId={} moderationRequestId={} transition={} "
                            + "occurredAt={} decidedAt={}",
                    spotId, moderationRequestId, reason, occurredAt, spot.moderationDecidedAt());
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "STALE");
            return;
        }
        if (fromReviewQueue && previous != ParkingSpotStatus.PENDING_REVIEW) {
            // The queue lists only spots in PENDING_REVIEW. A queue decision must neither publish a
            // spot still waiting for the AI check nor take down a published one: those are decided
            // through a moderation case.
            log.info("Ignoring review-queue decision for a spot that is not in review spotId={} "
                            + "moderationRequestId={} transition={} status={}",
                    spotId, moderationRequestId, reason, previous);
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), OUTCOME_NOT_IN_REVIEW);
            return;
        }
        if (!approve && spot.activatedAt() != null
                && (previous == ParkingSpotStatus.EXPIRED || previous == ParkingSpotStatus.FILLED)) {
            confirmRejectionAfterEnd(spot, moderationRequestId, now, startedNanos);
            return;
        }
        spot.trackModerationRequest(moderationRequestId);

        boolean changed;
        if (approve) {
            changed = spot.applyModeratorApproval(now, moderationPolicy);
        } else {
            ParkingSpotRejection rejection = ParkingSpotRejection.of(
                    RejectionReasonCode.MANUAL_MODERATOR_REJECTION,
                    sanitizeModeratorNote(resolutionNote),
                    RejectionSource.MODERATOR,
                    now,
                    moderatorUserId,
                    null);
            changed = spot.markRejectedByModerator(now, rejection);
        }
        if (!changed) {
            // Terminal or already-decided: replays and duplicates settle here as no-ops.
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "NO_CHANGE");
            return;
        }

        ParkingSpot saved = spots.save(spot);
        if (approve && saved.status() == ParkingSpotStatus.REVIEW_FAILED) {
            reason = ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION;
            ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
            enqueueOutcomeHistoryTrigger(saved, history);
            outbox.append(ParkingSpotReviewFailedEvent.of(saved, previous, reason, now));
            moderationMetrics.recordModerationFailure(reason, FailurePath.LATE_VERDICT);
            recordModerationOutcome(saved, previous, reason, moderationRequestId, now, startedNanos);
            return;
        }
        ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
        enqueueOutcomeHistoryTrigger(saved, history);
        if (saved.status() == ParkingSpotStatus.ACTIVE) {
            outbox.append(ParkingSpotActivatedEvent.of(saved, now));
        } else if (saved.status() == ParkingSpotStatus.REJECTED) {
            appendRejectionApplied(saved, ParkingSpotRejectionAppliedEvent.Source.MODERATOR, now);
        }
        recordModerationOutcome(saved, previous, reason, moderationRequestId, now, startedNanos);
    }

    /**
     * A moderator's case rejection reached a spot that was published and has since expired or been
     * taken. The spot keeps its final state; the rejection is confirmed with a history row and
     * {@code ParkingSpotRejectionApplied} ({@code appliedAfterEnd = true}), so the owner is charged and
     * told as for a live spot and may appeal. At most once per spot: the history row is the guard, so a
     * second decision or a replay settles as a no-op. Not for an erased owner's spot.
     */
    private void confirmRejectionAfterEnd(ParkingSpot spot, UUID moderationRequestId, Instant now,
                                          long startedNanos) {
        if (!rules.confirmRejectionAfterEnd()
                || AccountErasureHandler.ERASED_USER_SENTINEL.equals(spot.ownerUserId())
                || statusHistory.existsBySpotIdAndReason(spot.id(), REASON_REJECTED_AFTER_END)) {
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "NO_CHANGE");
            return;
        }
        recordHistory(spot, spot.status(), REASON_REJECTED_AFTER_END, now);
        outbox.append(ParkingSpotRejectionAppliedEvent.afterEnd(spot, now));
        moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), REASON_REJECTED_AFTER_END);
        log.info("Moderator rejection confirmed after the spot ended spotId={} moderationRequestId={} status={}",
                spot.id(), moderationRequestId, spot.status());
    }

    /**
     * Ends the open spots of an owner whose account was suspended: a pending spot fails its review, a
     * published one expires, both with reason {@code OWNER_SUSPENDED} and the usual event carrying it.
     * Nothing is charged and nothing comes back when the account is restored (a spot lives minutes). A
     * spot the owner's suspension found taken by a claim that could still be taken back stays taken: a
     * history row with the same reason closes the undo. Idempotent: a repeated suspension finds nothing
     * open. An owner being erased is left to the erasure, which ends the spots itself.
     *
     * <p>Only spots created no later than {@code suspendedAt} end. A newer spot means the account was
     * restored since and this suspension arrived late, or it was shared in the seconds until the gateway knew
     * of the suspension. That one runs out by itself (owner decision D-B5).
     *
     * @param suspendedAt when the suspension was decided; null or the epoch (the producer's value when the
     *                    time is unknown, as in a re-emitted old suspension) means now
     * @return the number of spots ended
     */
    public int endOpenSpotsOfSuspendedOwner(UUID ownerUserId, Instant suspendedAt) {
        if (!rules.suspensionEndsOpenSpots() || !ownerFence.admitWrite(ownerUserId)) {
            return 0;
        }
        Instant now = clock.instant();
        Instant createdBy = suspendedAt == null || Instant.EPOCH.equals(suspendedAt) ? now : suspendedAt;
        int ended = 0;
        for (ParkingSpot spot : spots.lockOpenOrRecentlyFilledByOwner(ownerUserId, now.minus(rules.claimUndoWindow()))) {
            if (spot.createdAt().isAfter(createdBy)) {
                continue;
            }
            ParkingSpotStatus previous = spot.status();
            if (previous == ParkingSpotStatus.FILLED) {
                statusHistory.findLatest(spot.id())
                        .filter(latest -> REASON_CLAIMED.equals(latest.reason()))
                        .ifPresent(latest -> recordHistory(spot, previous, REASON_OWNER_SUSPENDED, now));
            } else if (previous.isPendingModeration() ? spot.markReviewFailed(now) : spot.markExpired(now)) {
                ParkingSpot saved = spots.save(spot);
                recordHistory(saved, previous, REASON_OWNER_SUSPENDED, now);
                outbox.append(saved.status() == ParkingSpotStatus.REVIEW_FAILED
                        ? ParkingSpotReviewFailedEvent.of(saved, previous, REASON_OWNER_SUSPENDED, now)
                        : ParkingSpotExpiredEvent.of(saved, previous, now, REASON_OWNER_SUSPENDED));
                ended++;
            }
        }
        if (ended > 0) {
            log.info("Suspended owner's open spots ended count={}", ended);
        }
        return ended;
    }

    /**
     * Which of {@code mediaIds} a spot uses (any spot whose review did not fail), for media-service's
     * clean-up of photos that never became a spot.
     */
    @Transactional(readOnly = true)
    public Set<UUID> findMediaIdsInUse(Collection<UUID> mediaIds) {
        if (mediaIds == null || mediaIds.size() > MAX_MEDIA_USAGE_IDS || mediaIds.stream().anyMatch(Objects::isNull)) {
            throw new IllegalArgumentException("mediaIds must hold at most " + MAX_MEDIA_USAGE_IDS + " ids");
        }
        return spots.findMediaIdsInUse(Set.copyOf(mediaIds));
    }

    /**
     * Tells the owner's side that a rejection ended the share. The spot of an erased owner belongs
     * to nobody who could be told.
     */
    private void appendRejectionApplied(ParkingSpot rejected, ParkingSpotRejectionAppliedEvent.Source source,
                                        Instant now) {
        if (!AccountErasureHandler.ERASED_USER_SENTINEL.equals(rejected.ownerUserId())) {
            outbox.append(ParkingSpotRejectionAppliedEvent.of(rejected, source, now));
        }
    }

    private static String sanitizeModeratorNote(String note) {
        if (note == null || note.isBlank()) {
            return RejectionReasonCatalog.messageTr(RejectionReasonCode.MANUAL_MODERATOR_REJECTION);
        }
        String trimmed = note.trim();
        return trimmed.length() > 512 ? trimmed.substring(0, 512) : trimmed;
    }

    /**
     * Whether an AI result for the photo {@code mediaId} judged the photo of this spot. One that
     * did not is counted as {@link #OUTCOME_OTHER_PHOTO}. A spot that is not found counts as a
     * match: applying the result then reports it as before.
     */
    @Transactional(readOnly = true)
    public boolean aiResultJudgedPhotoOf(UUID parkingSpotId, UUID mediaId) {
        long startedNanos = System.nanoTime();
        boolean judgedThePhoto = spots.findById(parkingSpotId)
                .map(spot -> mediaId != null && mediaId.equals(spot.mediaId()))
                .orElse(true);
        if (!judgedThePhoto) {
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), OUTCOME_OTHER_PHOTO);
        }
        return judgedThePhoto;
    }

    /**
     * Applies the AI validation publication gate. Spots stay non-discoverable until
     * {@code PASSED}; uncertain results wait in {@code PENDING_REVIEW}; failures /
     * non-parking risks reject. Unknown statuses and provider gaps are fail-closed
     * (no transition — spot remains {@code PENDING_VALIDATION}).
     *
     * <p>Idempotent on three independent levels: the consumer's inbox drops duplicate
     * {@code eventId}s, {@code occurredAt} is compared against the spot's decision
     * watermark so an out-of-order verdict cannot overwrite a newer state, and the domain
     * transitions themselves only fire from the pending statuses. A result for a spot whose
     * review already failed (for example at {@code max-publishable-age}) is logged and
     * ignored without a write.
     *
     * @param statusName          PASSED / WARNING / FAILED (case-insensitive)
     * @param detectedRiskTypes   advisory risk type names from ai-validation-service
     * @param moderationRequestId the upstream event id, carried for tracing
     * @param occurredAt          when the verdict was produced (ordering watermark)
     * @return already-computed previous/resulting status for shadow comparison (no extra DB read)
     */
    public AiValidationApplyOutcome applyAiValidationResult(
            UUID parkingSpotId,
            String statusName,
            List<String> detectedRiskTypes,
            UUID moderationRequestId,
            Instant occurredAt) {
        return applyAiValidationResult(
                parkingSpotId, statusName, detectedRiskTypes, moderationRequestId, occurredAt, null, null);
    }

    public AiValidationApplyOutcome applyAiValidationResult(
            UUID parkingSpotId,
            String statusName,
            List<String> detectedRiskTypes,
            UUID moderationRequestId,
            Instant occurredAt,
            String rejectionReasonCode,
            String policyVersion) {
        long startedNanos = System.nanoTime();
        ParkingSpot spot = requireSpot(parkingSpotId);
        Instant now = clock.instant();
        ParkingSpotStatus previous = spot.status();

        if (previous == ParkingSpotStatus.REVIEW_FAILED) {
            // A late result (a slow provider, or a revalidation after the provider recovered)
            // for a review that already ended. Nothing is written, so it cannot republish the
            // spot or conflict with the transition that failed it.
            log.info("Ignoring AI validation result for a spot whose review already failed spotId={} "
                            + "moderationRequestId={} occurredAt={} decidedAt={}",
                    parkingSpotId, moderationRequestId, occurredAt, spot.moderationDecidedAt());
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), OUTCOME_REVIEW_ALREADY_FAILED);
            return new AiValidationApplyOutcome(previous, previous, AiValidationApplyOutcome.Kind.NO_CHANGE);
        }
        if (spot.isStaleModerationEvent(occurredAt)) {
            log.info("Ignoring stale AI validation result spotId={} moderationRequestId={} "
                            + "occurredAt={} decidedAt={}",
                    parkingSpotId, moderationRequestId, occurredAt, spot.moderationDecidedAt());
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "STALE");
            return new AiValidationApplyOutcome(previous, previous, AiValidationApplyOutcome.Kind.STALE);
        }

        String normalized = statusName == null ? "" : statusName.trim().toUpperCase(Locale.ROOT);
        boolean notParking = detectedRiskTypes != null
                && detectedRiskTypes.stream()
                .filter(r -> r != null && !r.isBlank())
                .map(r -> r.trim().toUpperCase(Locale.ROOT))
                .anyMatch("NOT_A_PARKING_SPOT"::equals);

        spot.trackModerationRequest(moderationRequestId);
        spot.recordLastAiPolicyVersion(policyVersion);
        boolean changed;
        String reason;
        if ("PASSED".equals(normalized) && !notParking) {
            changed = spot.applyAiValidationPassed(now, moderationPolicy);
            reason = "AI_PASSED";
        } else if ("WARNING".equals(normalized) && !notParking) {
            changed = spot.applyAiValidationUncertain(now, moderationPolicy);
            reason = "AI_PENDING_REVIEW";
        } else if ("FAILED".equals(normalized) || notParking) {
            RejectionReasonCode code = RejectionReasonCatalog.fromWireReason(
                    rejectionReasonCode != null ? rejectionReasonCode : "CLEARLY_UNRELATED_CONTENT");
            ParkingSpotRejection rejection = ParkingSpotRejection.of(
                    code,
                    RejectionSource.AI_POLICY,
                    now,
                    null,
                    policyVersion);
            changed = spot.applyAiValidationRejected(now, rejection);
            reason = "AI_REJECTED";
        } else {
            // Fail-closed: unknown / missing status leaves the spot pending validation.
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "UNKNOWN_STATUS");
            return new AiValidationApplyOutcome(
                    previous, previous, AiValidationApplyOutcome.Kind.UNKNOWN_STATUS);
        }

        if (!changed) {
            // Still persist last_ai_policy_version when status did not change.
            spots.save(spot);
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "NO_CHANGE");
            return new AiValidationApplyOutcome(previous, previous, AiValidationApplyOutcome.Kind.NO_CHANGE);
        }
        ParkingSpot saved = spots.save(spot);
        if ("PASSED".equals(normalized) && saved.status() == ParkingSpotStatus.REVIEW_FAILED) {
            reason = ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION;
            ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
            enqueueOutcomeHistoryTrigger(saved, history);
            outbox.append(ParkingSpotReviewFailedEvent.of(saved, previous, reason, now));
            moderationMetrics.recordModerationFailure(reason, FailurePath.LATE_VERDICT);
            recordModerationOutcome(saved, previous, reason, moderationRequestId, now, startedNanos);
            return new AiValidationApplyOutcome(
                    previous, saved.status(), AiValidationApplyOutcome.Kind.APPLIED);
        }
        ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
        enqueueOutcomeHistoryTrigger(saved, history);
        if (saved.status() == ParkingSpotStatus.ACTIVE) {
            outbox.append(ParkingSpotActivatedEvent.of(saved, now));
        } else if (saved.status() == ParkingSpotStatus.REJECTED) {
            appendRejectionApplied(saved, ParkingSpotRejectionAppliedEvent.Source.AI, now);
        }
        recordModerationOutcome(saved, previous, reason, moderationRequestId, now, startedNanos);
        return new AiValidationApplyOutcome(previous, saved.status(), AiValidationApplyOutcome.Kind.APPLIED);
    }


    /**
     * Applies Decision Engine FULL_PUBLISH authority using the same aggregate
     * publication path as a legacy AI {@code PASSED} result (history, activation
     * outbox, REVIEW_FAILED-on-stale-age). Does not parse AI status strings.
     *
     * @param policyVersion the AI policy that judged the photo, recorded on the spot as the legacy path
     *     does: the legacy policy reset rejects published spots that do not name the current one
     */
    public AiValidationApplyOutcome applyAuthoritativeFullPublish(
            UUID parkingSpotId,
            UUID moderationRequestId,
            Instant occurredAt,
            String policyVersion) {
        long startedNanos = System.nanoTime();
        ParkingSpot spot = requireSpot(parkingSpotId);
        Instant now = clock.instant();
        ParkingSpotStatus previous = spot.status();

        if (spot.isStaleModerationEvent(occurredAt)) {
            log.info("Ignoring stale authoritative FullPublish spotId={} moderationRequestId={} "
                            + "occurredAt={} decidedAt={}",
                    parkingSpotId, moderationRequestId, occurredAt, spot.moderationDecidedAt());
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "STALE");
            return new AiValidationApplyOutcome(previous, previous, AiValidationApplyOutcome.Kind.STALE);
        }

        spot.trackModerationRequest(moderationRequestId);
        spot.recordLastAiPolicyVersion(policyVersion);
        boolean changed = spot.applyAiValidationPassed(now, moderationPolicy);
        if (!changed) {
            moderationMetrics.recordProcessingDuration(elapsedSince(startedNanos), "NO_CHANGE");
            return new AiValidationApplyOutcome(previous, previous, AiValidationApplyOutcome.Kind.NO_CHANGE);
        }
        ParkingSpot saved = spots.save(spot);
        String reason = "AI_PASSED";
        if (saved.status() == ParkingSpotStatus.REVIEW_FAILED) {
            reason = ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION;
            ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
            enqueueOutcomeHistoryTrigger(saved, history);
            outbox.append(ParkingSpotReviewFailedEvent.of(saved, previous, reason, now));
            moderationMetrics.recordModerationFailure(reason, FailurePath.LATE_VERDICT);
            recordModerationOutcome(saved, previous, reason, moderationRequestId, now, startedNanos);
            return new AiValidationApplyOutcome(
                    previous, saved.status(), AiValidationApplyOutcome.Kind.APPLIED);
        }
        ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
        enqueueOutcomeHistoryTrigger(saved, history);
        if (saved.status() == ParkingSpotStatus.ACTIVE) {
            outbox.append(ParkingSpotActivatedEvent.of(saved, now));
        }
        recordModerationOutcome(saved, previous, reason, moderationRequestId, now, startedNanos);
        return new AiValidationApplyOutcome(previous, saved.status(), AiValidationApplyOutcome.Kind.APPLIED);
    }
    /**
     * Expires one batch of elapsed, published spots, earliest expiry first.
     *
     * <p>Each spot is claimed again ({@code FOR UPDATE SKIP LOCKED}) and expired in its own
     * transaction, as the moderation timeouts are (#812). A spot that cannot be loaded or expired
     * rolls back alone: it is logged at WARN with its id, counted, and left as it was, while the
     * rest of the batch goes on (#816). One such row used to fail every run, so no spot expired
     * any more. A spot another worker holds is skipped silently.
     *
     * @param unexpired what the batches of this run and the run before it could not expire
     * @return the number of spots that expired
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public int expireElapsedSpots(int batchSize, UnexpiredSpots unexpired) {
        if (batchSize < 1) {
            throw new IllegalArgumentException("batchSize must be positive");
        }
        Instant now = clock.instant();
        List<UUID> candidates = Objects.requireNonNull(spotTransactions.execute(status ->
                spots.findExpiredCandidateIds(now, batchSize)), "candidates");
        int expired = 0;
        for (UUID spotId : candidates) {
            try {
                expired += Objects.requireNonNull(
                        spotTransactions.execute(status -> expireClaimed(spotId, now)), "expired");
            } catch (RuntimeException exception) {
                moderationMetrics.recordExpirySkipped();
                if (unexpired.add(spotId)) {
                    warnOfUnexpired(spotId, exception, unexpired.failedLastRun(spotId));
                }
            }
        }
        return expired;
    }

    private static void warnOfUnexpired(UUID spotId, RuntimeException exception, boolean again) {
        String line = "Spot expiry skipped spotId={}: the spot could not be expired and stays as it was; "
                + "the rest of the batch goes on";
        if (again) {
            log.warn(line + " ({}, as in the run before)", spotId, exception.getClass().getSimpleName());
        } else {
            log.warn(line, spotId, exception);
        }
    }

    /** One spot of an expiry batch, inside its own transaction. */
    private int expireClaimed(UUID spotId, Instant now) {
        boolean ended = spots.claimExpiredCandidate(spotId, now)
                .map(spot -> expireIfElapsed(spot, now))
                .orElseGet(() -> accountErasure.endElapsedSpotWithoutPhoto(spotId, now));
        return ended ? 1 : 0;
    }

    /**
     * Resolves one batch of pending spots that are overdue or can no longer be published, so
     * no submission can sit pending forever.
     *
     * <p>Each spot is claimed again ({@code FOR UPDATE SKIP LOCKED}) and handled in its own
     * transaction. A spot that cannot be loaded or handled rolls back alone: it is logged at
     * WARN with its id, counted, and left pending, where the overdue gauge reports it, while
     * the rest of the batch goes on. A spot another worker holds is skipped silently.
     *
     * <p>A spot that reached {@code max-publishable-age} while still pending, at the AI gate
     * or in human review, moves to the terminal {@code REVIEW_FAILED} state with reason
     * {@code STALE_BEFORE_PUBLICATION}: the same age, timestamp and reason the publication
     * gate applies to a late approval, so waiting longer could never publish it. The batch
     * query selects such spots by age as well as by deadline, with no lower age bound, so
     * rows from before this rule (whose deadline the old SLA path kept moving) fail on the
     * first run, oldest first.
     *
     * <p>A fresh spot still at the AI gate gets a bounded retry: the request is re-published
     * through the outbox (never a direct call into ai-validation-service) and the deadline
     * is extended with per-attempt backoff. Once the attempts are exhausted the spot moves
     * to {@code REVIEW_FAILED}. A fresh spot whose human-review SLA elapsed has the breach
     * recorded (metric and log) and its window re-armed up to the publishable age.
     *
     * <p>Deliberately reverses the earlier "an SLA breach never rejects the submission"
     * rule (owner decision 2026-12-02, #807): that rule let reviews wait for months.
     *
     * @return the number of spots that were retried, breached or failed
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public int processModerationTimeouts(int batchSize) {
        if (batchSize < 1) {
            throw new IllegalArgumentException("batchSize must be positive");
        }
        Instant now = clock.instant();
        List<UUID> candidates = Objects.requireNonNull(spotTransactions.execute(status ->
                spots.findModerationTimeoutCandidateIds(
                        now, moderationPolicy.unpublishableCreatedAtOrBefore(now), batchSize)), "candidates");
        int handled = 0;
        for (UUID spotId : candidates) {
            try {
                handled += Objects.requireNonNull(
                        spotTransactions.execute(status -> processModerationTimeout(spotId, now)), "handled");
            } catch (RuntimeException exception) {
                moderationMetrics.recordTimeoutSkipped();
                log.warn("Moderation timeout skipped spotId={}: the spot could not be processed and stays "
                        + "pending; the rest of the batch goes on", spotId, exception);
            }
        }
        return handled;
    }

    /** One spot of a timeout batch, inside its own transaction. */
    private int processModerationTimeout(UUID spotId, Instant now) {
        Optional<ParkingSpot> claimed = spots.claimPendingModeration(spotId);
        if (claimed.isEmpty()) {
            // Decided since the batch was selected, or another worker holds it.
            return 0;
        }
        ParkingSpot spot = claimed.get();
        if (spot.isPastPublishableAge(now, moderationPolicy)) {
            moderationMetrics.recordTimeout(spot.status());
            return failPastPublishableAge(spot, now);
        }
        if (!spot.isModerationOverdue(now)) {
            return 0;
        }
        moderationMetrics.recordTimeout(spot.status());
        return spot.status() == ParkingSpotStatus.PENDING_VALIDATION
                ? retryOrFailValidation(spot, now)
                : recordReviewSlaBreach(spot, now);
    }

    /** The spot can no longer be published; end its wait the way a late approval would. */
    private int failPastPublishableAge(ParkingSpot spot, Instant now) {
        ParkingSpotStatus previous = spot.status();
        if (!spot.failIfPastPublishableAge(now, moderationPolicy)) {
            return 0;
        }
        return recordReviewFailure(
                spot, previous, ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION, now);
    }

    /** Re-requests the AI gate while attempts remain; otherwise fails the spot terminally. */
    private int retryOrFailValidation(ParkingSpot spot, Instant now) {
        ParkingSpotStatus previous = spot.status();
        if (spot.recordValidationRetry(now, moderationPolicy)) {
            ParkingSpot saved = spots.save(spot);
            outbox.append(ParkingSpotModerationRetryRequestedEvent.of(saved, now));
            moderationMetrics.recordRetry(saved.moderationAttempts());
            log.warn("Moderation retry requested spotId={} moderationRequestId={} transition=RETRY "
                            + "attempt={} queueLatencyMs={} nextDeadlineAt={}",
                    saved.id(), saved.moderationRequestId(), saved.moderationAttempts(),
                    saved.moderationWaitAt(now).toMillis(), saved.moderationDeadlineAt());
            return 1;
        }
        return failModeration(spot, previous, ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED, now);
    }

    /**
     * Human review SLA elapsed on a spot that can still be published; record the breach and
     * re-arm the review window, never past the publishable age.
     */
    private int recordReviewSlaBreach(ParkingSpot spot, Instant now) {
        if (!spot.recordReviewSlaBreach(now, moderationPolicy)) {
            return 0;
        }
        ParkingSpot saved = spots.save(spot);
        moderationMetrics.recordReviewSlaBreach(saved.reviewSlaBreachedAt() != null
                ? Duration.between(saved.createdAt(), saved.reviewSlaBreachedAt())
                : Duration.ZERO);
        log.warn("Moderation review SLA breached spotId={} moderationRequestId={} "
                        + "transition=REVIEW_SLA_BREACH status={} queueLatencyMs={} nextDeadlineAt={}",
                saved.id(), saved.moderationRequestId(), saved.status(),
                saved.moderationWaitAt(now).toMillis(), saved.moderationDeadlineAt());
        return 1;
    }

    private int failModeration(ParkingSpot spot, ParkingSpotStatus previous, String reason, Instant now) {
        if (!spot.markReviewFailed(now)) {
            return 0;
        }
        return recordReviewFailure(spot, previous, reason, now);
    }

    /**
     * Persists a {@code REVIEW_FAILED} transition the timeout job made, with the same history
     * row, outcome trigger, {@link ParkingSpotReviewFailedEvent} and failure metric as every
     * other path into that state.
     */
    private int recordReviewFailure(ParkingSpot spot, ParkingSpotStatus previous, String reason, Instant now) {
        ParkingSpot saved = spots.save(spot);
        ParkingSpotStatusHistory history = recordHistory(saved, previous, reason, now);
        enqueueOutcomeHistoryTrigger(saved, history);
        outbox.append(ParkingSpotReviewFailedEvent.of(saved, previous, reason, now));
        moderationMetrics.recordModerationFailure(reason, FailurePath.TIMEOUT_JOB);
        moderationMetrics.recordQueueLatency(saved.moderationWaitAt(now), saved.status());
        // A review nobody answered in time is an expected outcome: INFO, like a late approval.
        // Running out of AI-gate retries means the pipeline failed the spot: WARN.
        log.atLevel(ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION.equals(reason) ? Level.INFO : Level.WARN)
                .log("Moderation failed terminally spotId={} moderationRequestId={} transition={}->{} "
                                + "reason={} attempt={} queueLatencyMs={}",
                        saved.id(), saved.moderationRequestId(), previous, saved.status(), reason,
                        saved.moderationAttempts(), saved.moderationWaitAt(now).toMillis());
        return 1;
    }

    /**
     * Nearby search filtering out expired/filled/rejected/illegal spots. Coordinates
     * follow the Public Explore rules (finite, latitude -90..90, longitude -180..180) and
     * are checked before the spot query runs or the search is logged (CL-F38b).
     */
    public List<ParkingSpot> searchNearby(SearchNearbyQuery query) {
        requireCoordinates(query.latitude(), query.longitude());
        Instant now = clock.instant();
        double radius = resolveRadius(query.radiusMeters());
        int limit = resolveLimit(query.limit());

        List<ParkingSpot> visible = spots.findNearby(query.latitude(), query.longitude(), radius, limit).stream()
                .filter(spot -> spot.isVisibleForSearch(now, rules.singleReportHides()))
                .limit(limit)
                .toList();

        UUID searcher = query.searcherUserId();
        if (query.logSearch()
                && !isRepeatSearch(searcher, query.latitude(), query.longitude(), radius, now)
                && (searcher == null || ownerFence.admitWrite(searcher))) {
            searchLogs.save(ParkingSpotSearchLog.record(
                    searcher, query.latitude(), query.longitude(), radius, visible.size(), now));
        }

        exposureShadow.maybeEvaluateNearbySearch(
                visible,
                query.latitude(),
                query.longitude(),
                radius,
                limit,
                query.searcherUserId() != null);

        return visible;
    }

    /**
     * Whether a search the user logged within {@link #REPEAT_SEARCH_WINDOW} already covers this one
     * (#669): a center this close, and a radius at least this large.
     */
    private boolean isRepeatSearch(UUID searcher, double latitude, double longitude, double radius,
                                   Instant now) {
        if (searcher == null) {
            return false;
        }
        return searchLogs.findBySearcherSince(searcher, now.minus(REPEAT_SEARCH_WINDOW)).stream()
                .anyMatch(previous -> previous.radiusMeters() >= radius
                        && GeographyDistanceMeters.haversineMeters(
                                previous.latitude(), previous.longitude(), latitude, longitude)
                        <= REPEAT_SEARCH_DISTANCE_METERS);
    }

    private static void requireCoordinates(double latitude, double longitude) {
        if (!Double.isFinite(latitude) || latitude < -90.0 || latitude > 90.0) {
            throw new IllegalArgumentException("latitude must be a finite value between -90 and 90");
        }
        if (!Double.isFinite(longitude) || longitude < -180.0 || longitude > 180.0) {
            throw new IllegalArgumentException("longitude must be a finite value between -180 and 180");
        }
    }

    /** Resolves the search radius: default when absent, else bounded to (0, max]. */
    private double resolveRadius(Double requested) {
        if (requested == null) {
            return searchSettings.defaultRadiusMeters();
        }
        // NaN fails every comparison below, so it needs its own check.
        if (!Double.isFinite(requested) || requested <= 0 || requested > searchSettings.maxRadiusMeters()) {
            throw new IllegalArgumentException(
                    "radius must be between 0 (exclusive) and " + searchSettings.maxRadiusMeters() + " meters");
        }
        return requested;
    }

    /** Resolves the result limit: default when absent, else bounded to (0, max]. */
    private int resolveLimit(Integer requested) {
        if (requested == null) {
            return searchSettings.defaultResultLimit();
        }
        if (requested <= 0 || requested > searchSettings.maxResultLimit()) {
            throw new IllegalArgumentException(
                    "limit must be between 1 and " + searchSettings.maxResultLimit());
        }
        return requested;
    }

    private ParkingSpot requireSpot(UUID spotId) {
        return spots.findById(spotId)
                .orElseThrow(() -> new ParkingException(ParkingErrorCode.SPOT_NOT_FOUND));
    }

    /**
     * Transitions a time-elapsed, published, non-terminal spot to EXPIRED (with history +
     * event).
     *
     * <p>Spots awaiting moderation are skipped outright: their advertised lifetime has not
     * started, so there is nothing to elapse. This guard matters most on the read paths
     * ({@code getMySpot}, {@code getSpotForViewer}), where an owner merely opening their
     * own pending submission used to expire it — after which the arriving verdict was
     * silently discarded because the spot was no longer pending.
     */
    private boolean expireIfElapsed(ParkingSpot spot, Instant now) {
        if (!hasElapsed(spot, now)) {
            return false;
        }
        ParkingSpotStatus previous = spot.status();
        if (!spot.markExpired(now)) {
            return false;
        }
        spots.save(spot);
        ParkingSpotStatusHistory history = recordHistory(spot, previous, "EXPIRED", now);
        enqueueOutcomeHistoryTrigger(spot, history);
        outbox.append(ParkingSpotExpiredEvent.of(spot, previous, now));
        if (spot.activatedAt() == null) {
            // Unreachable by construction — a spot cannot leave the pending statuses without
            // being activated, rejected or failed. Alarm rather than fail: this counter is the
            // regression detector for the very defect this lifecycle was built to prevent.
            moderationMetrics.recordExpiredBeforeApproved();
            log.error("Invariant violated: spot expired before it was ever published spotId={} "
                    + "previousStatus={} createdAt={}", spot.id(), previous, spot.createdAt());
        }
        return true;
    }

    /**
     * Whether {@link #expireIfElapsed} would expire the spot. The paths that refuse an elapsed
     * spot ask only this: the refusal rolls their transaction back, and an expiry written on the
     * way would be discarded with it, on every such request.
     */
    private static boolean hasElapsed(ParkingSpot spot, Instant now) {
        return !spot.isPendingModeration() && !spot.isTerminal() && spot.isTimeExpired(now);
    }

    /** Emits the queue-latency metric and the structured lifecycle log for one verdict. */
    private void recordModerationOutcome(ParkingSpot spot, ParkingSpotStatus previous, String reason,
                                         UUID moderationRequestId, Instant now, long startedNanos) {
        Duration queueLatency = spot.moderationWaitAt(now);
        Duration processing = elapsedSince(startedNanos);
        moderationMetrics.recordQueueLatency(queueLatency, spot.status());
        moderationMetrics.recordProcessingDuration(processing, reason);
        log.info("Spot lifecycle transition spotId={} moderationRequestId={} transition={}->{} reason={} "
                        + "attempt={} queueLatencyMs={} processingMs={} activatedAt={} expiresAt={}",
                spot.id(), moderationRequestId, previous, spot.status(), reason, spot.moderationAttempts(),
                queueLatency.toMillis(), processing.toMillis(), spot.activatedAt(), spot.expiresAt());
    }

    private static Duration elapsedSince(long startedNanos) {
        return Duration.ofNanos(System.nanoTime() - startedNanos);
    }

    private void emitVerificationEvent(ParkingSpot spot, UUID verifierUserId, VerificationResult result,
                                       ParkingSpotStatus previous, Instant now) {
        if (spot.status() == ParkingSpotStatus.FILLED && previous != ParkingSpotStatus.FILLED) {
            outbox.append(ParkingSpotMarkedFilledEvent.of(spot, now));
        } else if (result == VerificationResult.AVAILABLE
                || result == VerificationResult.ILLEGAL_OR_RISKY) {
            outbox.append(ParkingSpotVerifiedEvent.of(spot, verifierUserId, result, now));
        }
        // Single filled-report (→SUSPICIOUS) and wrong-vehicle/invalid signals carry
        // no dedicated event; the status-history row captures them.
    }

    private ParkingSpotStatusHistory recordHistory(ParkingSpot spot, ParkingSpotStatus previous, String reason, Instant now) {
        ParkingSpotStatusHistory history = ParkingSpotStatusHistory.record(spot.id(), previous, spot.status(), reason, now);
        statusHistory.save(history);
        return history;
    }

    private void enqueueOutcomeVerificationTrigger(ParkingSpot spot, ParkingSpotVerification verification) {
        // Exhaustive without a default: a new VerificationResult must fail compilation here.
        OutcomeEvaluationTrigger triggerType = switch (verification.result()) {
            case AVAILABLE -> OutcomeEvaluationTrigger.VERIFICATION_AVAILABLE;
            case INVALID, ILLEGAL_OR_RISKY, WRONG_VEHICLE_SIZE -> OutcomeEvaluationTrigger.NEGATIVE_VERIFICATION;
            case FILLED -> OutcomeEvaluationTrigger.FILLED_REPORT;
        };
        enqueueOutcomeTrigger(spot.id(), triggerType, verification.id(), verification.createdAt());
    }

    private void enqueueOutcomeHistoryTrigger(ParkingSpot spot, ParkingSpotStatusHistory history) {
        OutcomeEvaluationTrigger triggerType = switch (history.reason()) {
            case "CLAIMED" -> OutcomeEvaluationTrigger.CLAIM;
            case "MODERATOR_REJECTED" -> OutcomeEvaluationTrigger.MODERATOR_REJECTION;
            case "EXPIRED" -> OutcomeEvaluationTrigger.EXPIRATION;
            case ParkingSpotReviewFailedEvent.REASON_RETRIES_EXHAUSTED,
                    ParkingSpotReviewFailedEvent.REASON_STALE_BEFORE_PUBLICATION -> OutcomeEvaluationTrigger.REVIEW_FAILURE;
            case "AI_PASSED", "MODERATOR_APPROVED" -> OutcomeEvaluationTrigger.PUBLICATION;
            default -> null;
        };
        if (triggerType != null) {
            enqueueOutcomeTrigger(spot.id(), triggerType, history.id(), history.createdAt());
        }
    }

    private void enqueueOutcomeTrigger(
            UUID parkingSpotId,
            OutcomeEvaluationTrigger triggerType,
            UUID triggerReference,
            Instant evidenceCutoffAt) {
        outcomeTriggers.enqueue(new OutcomeEvaluationTriggerRequest(
                OutcomeEvaluationIdentity.forTrigger(parkingSpotId, triggerType, triggerReference, evidenceCutoffAt),
                parkingSpotId,
                triggerType,
                triggerReference,
                evidenceCutoffAt,
                evidenceCutoffAt));
    }
}
