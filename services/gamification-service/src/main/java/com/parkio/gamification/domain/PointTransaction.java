package com.parkio.gamification.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * An immutable ledger entry for a single point change. {@code idempotencyKey} makes
 * applying the same logical award/penalty twice a no-op. {@code points} is always a
 * positive magnitude; {@link #direction} says whether it was added or removed.
 *
 * <p>A refund is never an edit: it is a new entry with the source type of the entry it
 * gives back, the opposite direction, and {@code reversesTransactionId} naming that entry.
 * {@code relatedCaseId} is the moderation case a penalty was decided on, when there is one.
 */
public final class PointTransaction {

    private final UUID id;
    private final UUID userId;
    private final String idempotencyKey;
    private final PointSourceType sourceType;
    private final PointDirection direction;
    private final long points;
    private final UUID relatedEventId;
    private final UUID relatedSpotId;
    private final UUID relatedCaseId;
    private final UUID reversesTransactionId;
    private final Instant createdAt;

    public PointTransaction(UUID id, UUID userId, String idempotencyKey, PointSourceType sourceType,
                            PointDirection direction, long points, UUID relatedEventId,
                            UUID relatedSpotId, UUID relatedCaseId, UUID reversesTransactionId,
                            Instant createdAt) {
        this.id = Objects.requireNonNull(id, "id");
        this.userId = Objects.requireNonNull(userId, "userId");
        this.idempotencyKey = Objects.requireNonNull(idempotencyKey, "idempotencyKey");
        this.sourceType = Objects.requireNonNull(sourceType, "sourceType");
        this.direction = Objects.requireNonNull(direction, "direction");
        if (points < 0) {
            throw new IllegalArgumentException("points must be a non-negative magnitude");
        }
        this.points = points;
        this.relatedEventId = relatedEventId;
        this.relatedSpotId = relatedSpotId;
        this.relatedCaseId = relatedCaseId;
        this.reversesTransactionId = reversesTransactionId;
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
    }

    public static PointTransaction record(UUID userId, String idempotencyKey, PointSourceType sourceType,
                                          PointDirection direction, long points, UUID relatedEventId,
                                          UUID relatedSpotId, Instant now) {
        return record(userId, idempotencyKey, sourceType, direction, points, relatedEventId, relatedSpotId,
                null, null, now);
    }

    public static PointTransaction record(UUID userId, String idempotencyKey, PointSourceType sourceType,
                                          PointDirection direction, long points, UUID relatedEventId,
                                          UUID relatedSpotId, UUID relatedCaseId, UUID reversesTransactionId,
                                          Instant now) {
        return new PointTransaction(UUID.randomUUID(), userId, idempotencyKey, sourceType, direction,
                points, relatedEventId, relatedSpotId, relatedCaseId, reversesTransactionId, now);
    }

    /** Signed effect on the user's total ({@code +points} earned, {@code -points} deducted). */
    public long signedPoints() {
        return direction == PointDirection.EARNED ? points : -points;
    }

    /**
     * Whether this entry gives back what an earlier entry changed: it names that entry, or (a
     * penalty older than the ledger, given back by the rule's amount) it has a {@code refund:} key.
     */
    public boolean isRefund() {
        return reversesTransactionId != null || (idempotencyKey != null && idempotencyKey.startsWith("refund:"));
    }

    public UUID id() {
        return id;
    }

    public UUID userId() {
        return userId;
    }

    public String idempotencyKey() {
        return idempotencyKey;
    }

    public PointSourceType sourceType() {
        return sourceType;
    }

    public PointDirection direction() {
        return direction;
    }

    public long points() {
        return points;
    }

    public UUID relatedEventId() {
        return relatedEventId;
    }

    public UUID relatedSpotId() {
        return relatedSpotId;
    }

    public UUID relatedCaseId() {
        return relatedCaseId;
    }

    public UUID reversesTransactionId() {
        return reversesTransactionId;
    }

    public Instant createdAt() {
        return createdAt;
    }
}
