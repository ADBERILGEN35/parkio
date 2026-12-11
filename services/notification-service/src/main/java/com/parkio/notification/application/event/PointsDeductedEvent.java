package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.Set;
import java.util.UUID;

/**
 * Local copy of gamification-service's {@code PointsDeducted} payload (event-contracts.md). {@code refund} (additive,
 * C16) is true when the points take back the reward of a claim the claimer undid; {@code relatedEventId} then names
 * the undo ({@code ParkingSpotClaimUndone}). Absent in events of older producers, read as false.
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

    /** A reward for a claim; taken back ({@code refund}) from the claimer and the owner when the claim is undone. */
    public static final String SOURCE_PARKING_CLAIMED = "PARKING_CLAIMED";

    /** The owner's penalty for a spot a moderator rejected; {@code relatedEventId} names the rejection's event. */
    public static final String SOURCE_PENALTY_ILLEGAL_RISK = "PENALTY_ILLEGAL_RISK";

    /** The penalties of a moderator's DEDUCT_POINTS decision; {@code relatedEventId} names the case's decision. */
    public static final Set<String> ACCOUNT_PENALTY_SOURCES = Set.of("PENALTY_FAKE", "PENALTY_SPAM");

    public boolean isRefund() {
        return Boolean.TRUE.equals(refund);
    }
}
