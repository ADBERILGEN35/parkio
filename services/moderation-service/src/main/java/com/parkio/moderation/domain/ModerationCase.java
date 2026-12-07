package com.parkio.moderation.domain;

import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * Aggregate root for a moderation case. Targets another service's entity by id only
 * ({@code targetId}); moderation-service never mutates that entity — it emits events.
 * Pure domain: no framework dependencies.
 */
public final class ModerationCase {

    private final UUID id;
    /** Changes only when a media case moves to the spot its media belongs to ({@link #moveToSpot}). */
    private ModerationTargetType targetType;
    private UUID targetId;
    /**
     * The owner of the targeted entity (the spot owner for PARKING_SPOT cases, the user
     * for USER cases), when known. Nullable: cases opened from a user report or an AI/media
     * signal don't know the owner. Lets the moderator-rejection event carry {@code ownerUserId}.
     */
    private final UUID ownerUserId;
    private final ModerationReason reason;
    private final ModerationSeverity severity;
    private ModerationStatus status;
    private UUID assignedModeratorId;
    private int reportCount;
    private ModerationAction resolutionAction;
    private String resolutionNote;
    private final Instant openedAt;
    private Instant updatedAt;
    private Instant resolvedAt;
    /**
     * Why an {@link ModerationStatus#EXPIRED EXPIRED} case closed: parking-service's reason for
     * failing the spot's review, e.g. {@code STALE_BEFORE_PUBLICATION} (#814), or
     * {@code OWNER_ERASED} when the spot's owner was erased (#841). Null otherwise.
     */
    private String expiryReason;
    private final Long version;

    public ModerationCase(UUID id, ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                          ModerationReason reason, ModerationSeverity severity, ModerationStatus status,
                          UUID assignedModeratorId, int reportCount, ModerationAction resolutionAction,
                          String resolutionNote, Instant openedAt, Instant updatedAt, Instant resolvedAt,
                          Long version) {
        this(id, targetType, targetId, ownerUserId, reason, severity, status, assignedModeratorId, reportCount,
                resolutionAction, resolutionNote, openedAt, updatedAt, resolvedAt, null, version);
    }

    public ModerationCase(UUID id, ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                          ModerationReason reason, ModerationSeverity severity, ModerationStatus status,
                          UUID assignedModeratorId, int reportCount, ModerationAction resolutionAction,
                          String resolutionNote, Instant openedAt, Instant updatedAt, Instant resolvedAt,
                          String expiryReason, Long version) {
        this.id = Objects.requireNonNull(id, "id");
        this.targetType = Objects.requireNonNull(targetType, "targetType");
        this.targetId = Objects.requireNonNull(targetId, "targetId");
        this.ownerUserId = ownerUserId;
        this.reason = Objects.requireNonNull(reason, "reason");
        this.severity = Objects.requireNonNull(severity, "severity");
        this.status = Objects.requireNonNull(status, "status");
        this.assignedModeratorId = assignedModeratorId;
        this.reportCount = reportCount;
        this.resolutionAction = resolutionAction;
        this.resolutionNote = resolutionNote;
        this.openedAt = Objects.requireNonNull(openedAt, "openedAt");
        this.updatedAt = Objects.requireNonNull(updatedAt, "updatedAt");
        this.resolvedAt = resolvedAt;
        this.expiryReason = expiryReason;
        this.version = version;
    }

    /** Opens a new case with a first report counted. {@code ownerUserId} may be null. */
    public static ModerationCase open(ModerationTargetType targetType, UUID targetId, UUID ownerUserId,
                                      ModerationReason reason, ModerationSeverity severity, Instant now) {
        return new ModerationCase(UUID.randomUUID(), targetType, targetId, ownerUserId, reason, severity,
                ModerationStatus.OPEN, null, 1, null, null, now, now, null, null);
    }

    /**
     * Opens the case that carries a decision taken from the spot review queue (#808) on a spot
     * the AI could not decide. No report fed it, so its report count is zero. Its id is
     * {@link #spotReviewCaseId}, so two decisions racing for one spot collide on one row
     * instead of both going through.
     */
    public static ModerationCase openSpotReview(UUID spotId, Instant now) {
        ModerationReason reason = ModerationReason.AI_UNCERTAIN;
        return new ModerationCase(spotReviewCaseId(spotId), ModerationTargetType.PARKING_SPOT, spotId, null,
                reason, reason.defaultSeverity(), ModerationStatus.OPEN, null, 0, null, null, now, now, null, null);
    }

    /** The id of the spot review case of {@code spotId}: always the same for one spot. */
    public static UUID spotReviewCaseId(UUID spotId) {
        Objects.requireNonNull(spotId, "spotId");
        return UUID.nameUUIDFromBytes(("parkio:spot-review:" + spotId).getBytes(StandardCharsets.UTF_8));
    }

    /** Records that another report fed into this still-open case. */
    public void registerAdditionalReport(Instant now) {
        this.reportCount++;
        this.updatedAt = now;
    }

    /**
     * Moves a still-open case about a media object to the spot that media turned out to belong to
     * (#821). ai-validation reports a spot photo for the upload before it reports it for the spot,
     * so the photo's case may open on the media first; it becomes the spot's case, keeping its id,
     * reports, assignment and status, because the spot is what a moderator's decision acts on.
     */
    public void moveToSpot(UUID spotId, Instant now) {
        ensureNotTerminal();
        if (targetType != ModerationTargetType.MEDIA) {
            throw new IllegalStateException("Only a case about a media object moves to its spot; this one is about "
                    + targetType + ".");
        }
        this.targetType = ModerationTargetType.PARKING_SPOT;
        this.targetId = Objects.requireNonNull(spotId, "spotId");
        this.updatedAt = now;
    }

    /** Assigns the case to a moderator (OPEN/IN_REVIEW only). */
    public void assignTo(UUID moderatorId, Instant now) {
        ensureNotTerminal();
        this.assignedModeratorId = Objects.requireNonNull(moderatorId, "moderatorId");
        this.status = ModerationStatus.IN_REVIEW;
        this.updatedAt = now;
    }

    /**
     * Resolves the case. {@link ModerationAction#APPROVE} dismisses it ({@code REJECTED}
     * status); any other action upholds it ({@code RESOLVED}).
     */
    public void resolve(ModerationAction action, String note, Instant now) {
        ensureNotTerminal();
        this.resolutionAction = Objects.requireNonNull(action, "action");
        this.resolutionNote = note;
        this.resolvedAt = now;
        this.updatedAt = now;
        this.status = action == ModerationAction.APPROVE ? ModerationStatus.REJECTED : ModerationStatus.RESOLVED;
    }

    /**
     * Closes a still-open case without a decision because the spot's review ended in
     * parking-service first (#814): the spot is never published and parking-service ignores any
     * decision about it. {@code reason} is parking-service's, e.g. {@code STALE_BEFORE_PUBLICATION}.
     * No action is recorded: nobody decided.
     */
    public void expire(String reason, Instant now) {
        ensureNotTerminal();
        this.status = ModerationStatus.EXPIRED;
        this.expiryReason = Objects.requireNonNull(reason, "reason");
        this.resolvedAt = now;
        this.updatedAt = now;
    }

    /** Refuses any further step on an EXPIRED case with {@code CASE_EXPIRED}, naming why it closed. */
    public void ensureNotExpired() {
        if (status == ModerationStatus.EXPIRED) {
            throw new ModerationException(ModerationErrorCode.CASE_EXPIRED,
                    "Case expired: the spot's review ended in parking-service (" + expiryReason
                            + ") before a decision. The spot will not be published, so the case takes no decision.");
        }
    }

    private void ensureNotTerminal() {
        ensureNotExpired();
        if (status.isTerminal()) {
            throw new ModerationException(ModerationErrorCode.INVALID_CASE_STATE,
                    "Case is already " + status + ".");
        }
    }

    public boolean isResolved() {
        return status == ModerationStatus.RESOLVED;
    }

    public boolean targetsUser(UUID userId) {
        return targetType == ModerationTargetType.USER && targetId.equals(userId);
    }

    /**
     * The one rule for which decisions a user can appeal (#667): a RESOLVED case about their
     * account, resolved with an {@link ModerationAction#isAppealable() appealable} action. The
     * list of decisions, {@code createAppeal} and the resolution event all use it.
     */
    public boolean isAppealableBy(UUID userId) {
        return targetsUser(userId) && isResolved() && resolutionAction != null && resolutionAction.isAppealable();
    }

    public UUID id() {
        return id;
    }

    public ModerationTargetType targetType() {
        return targetType;
    }

    public UUID targetId() {
        return targetId;
    }

    /** The owner of the targeted entity, when known (nullable). */
    public UUID ownerUserId() {
        return ownerUserId;
    }

    public ModerationReason reason() {
        return reason;
    }

    public ModerationSeverity severity() {
        return severity;
    }

    public ModerationStatus status() {
        return status;
    }

    public UUID assignedModeratorId() {
        return assignedModeratorId;
    }

    public int reportCount() {
        return reportCount;
    }

    public ModerationAction resolutionAction() {
        return resolutionAction;
    }

    public String resolutionNote() {
        return resolutionNote;
    }

    public Instant openedAt() {
        return openedAt;
    }

    public Instant updatedAt() {
        return updatedAt;
    }

    public Instant resolvedAt() {
        return resolvedAt;
    }

    /** parking-service's reason for failing the spot's review, for an EXPIRED case (nullable). */
    public String expiryReason() {
        return expiryReason;
    }

    public Long version() {
        return version;
    }
}
