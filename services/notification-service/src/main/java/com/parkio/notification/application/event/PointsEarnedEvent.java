package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of gamification-service's {@code PointsEarned} payload (event-contracts.md). {@code refund} (additive,
 * C16) is true when the points give back a penalty an accepted appeal reversed; {@code relatedEventId} then names
 * the reversal ({@code ModerationDecisionReversed}). Absent in events of older producers, read as false.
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

    /** The source of the reward gamification-service pays the owner of a share. */
    public static final String SOURCE_PARKING_UPLOAD = "PARKING_UPLOAD";

    /**
     * Whether this is the reward for a share: gamification-service pays it when the spot is published and names
     * that event ({@code ParkingSpotActivated}) as {@code relatedEventId}, so the reward can join the owner's
     * notice of the publication.
     */
    public boolean isUploadReward() {
        return SOURCE_PARKING_UPLOAD.equals(sourceType) && relatedEventId != null && !isRefund();
    }

    /** Points given back by an accepted appeal: part of that appeal's notice, never one of their own (C16). */
    public boolean isRefund() {
        return Boolean.TRUE.equals(refund);
    }
}
