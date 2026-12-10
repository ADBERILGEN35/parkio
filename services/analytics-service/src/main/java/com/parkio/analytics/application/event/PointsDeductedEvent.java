package com.parkio.analytics.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of gamification-service's {@code PointsDeducted} payload (event-contracts.md).
 * {@code refund} is true when the deduction takes back an earlier reward; absent on older producers.
 */
public record PointsDeductedEvent(
        UUID eventId,
        UUID userId,
        long points,
        String sourceType,
        long totalPoints,
        UUID relatedEventId,
        Instant occurredAt,
        Boolean refund) {

    public static final String TYPE = "PointsDeducted";

    public boolean isRefund() {
        return Boolean.TRUE.equals(refund);
    }
}
