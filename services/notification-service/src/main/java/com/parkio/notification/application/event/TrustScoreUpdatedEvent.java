package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of gamification-service's {@code TrustScoreUpdated} payload (event-contracts.md). {@code reason} is the
 * trust rule key; {@code relatedEventId} names the event that caused the change. {@code refund} (additive, C16) is
 * true when the change gives back an earlier one: an increase after an accepted appeal (related event: the
 * reversal), a decrease after an undone claim (related event: the undo). Absent in older events, read as false.
 */
public record TrustScoreUpdatedEvent(
        UUID eventId,
        UUID userId,
        int previousScore,
        int newScore,
        String reason,
        UUID relatedEventId,
        Instant occurredAt,
        Boolean refund) {

    /** The owner's trust penalty for a spot a moderator rejected. */
    public static final String REASON_SPOT_REJECTED_OWNER = "TRUST_SPOT_REJECTED_OWNER";

    /** The trust penalty of a moderator's REDUCE_TRUST decision on a case about the account. */
    public static final String REASON_MODERATION_PENALTY = "TRUST_MODERATION_PENALTY";

    /** The owner's trust gain for a claim of the owner's spot; taken back when the claimer undoes the claim. */
    public static final String REASON_SPOT_CLAIMED_OWNER = "TRUST_SPOT_CLAIMED_OWNER";

    public boolean isRefund() {
        return Boolean.TRUE.equals(refund);
    }

    public boolean increased() {
        return newScore >= previousScore;
    }
}