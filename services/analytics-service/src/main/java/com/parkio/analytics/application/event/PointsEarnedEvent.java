package com.parkio.analytics.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of gamification-service's {@code PointsEarned} payload (event-contracts.md).
 * {@code refund} is true when the points give back an earlier penalty; absent on older producers.
 */
public record PointsEarnedEvent(
        UUID eventId,
        UUID userId,
        long points,
        String sourceType,
        long totalPoints,
        UUID relatedEventId,
        Instant occurredAt,
        Boolean refund) {

    public PointsEarnedEvent(UUID eventId, UUID userId, long points, String sourceType, long totalPoints,
                             UUID relatedEventId, Instant occurredAt) {
        this(eventId, userId, points, sourceType, totalPoints, relatedEventId, occurredAt, null);
    }

    public boolean isRefund() {
        return Boolean.TRUE.equals(refund);
    }
}
