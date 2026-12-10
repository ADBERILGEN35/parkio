package com.parkio.gamification.domain.event;

import com.parkio.gamification.domain.PointSourceType;
import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when a user loses points (penalty).
 * {@code aggregateVersion} is the {@code user_level_progress} row version after this change. It
 * grows with every change to the user's points, so a projection keeps the highest one it has
 * seen instead of whichever event arrived last (U12).
 * {@code refund} is true when the change gives back an earlier one (an accepted appeal or an
 * undone claim); {@code relatedEventId} is then the reversal or undo event's id. Consumers leave such
 * events out of earned and deducted counts (C16).
 */
public record PointsDeductedEvent(
        UUID eventId,
        UUID userId,
        long points,
        PointSourceType sourceType,
        long totalPoints,
        UUID relatedEventId,
        Instant occurredAt,
        long aggregateVersion,
        boolean refund) implements GamificationEvent {

    public static final String TYPE = "PointsDeducted";

    public static PointsDeductedEvent of(UUID userId, long points, PointSourceType sourceType,
                                         long totalPoints, UUID relatedEventId, Instant occurredAt,
                                         long aggregateVersion) {
        return of(userId, points, sourceType, totalPoints, relatedEventId, occurredAt, aggregateVersion, false);
    }

    public static PointsDeductedEvent of(UUID userId, long points, PointSourceType sourceType,
                                         long totalPoints, UUID relatedEventId, Instant occurredAt,
                                         long aggregateVersion, boolean refund) {
        return new PointsDeductedEvent(UUID.randomUUID(), userId, points, sourceType, totalPoints,
                relatedEventId, occurredAt, aggregateVersion, refund);
    }

    @Override
    public UUID aggregateId() {
        return userId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
