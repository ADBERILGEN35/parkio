package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotRejectionApplied} payload (event-contracts.md): a
 * rejection ended a share. {@code source} says what kind of decider rejected it: {@code AI} for the
 * automatic refusal of the photo of a spot that was never published, {@code MODERATOR} for a decision
 * made here. Only the fields moderation uses are mirrored; the owner id is not.
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        String source,
        Instant occurredAt) {

    private static final String SOURCE_AI = "AI";

    /** Whether the automatic photo check refused the spot, not a moderator. */
    public boolean fromAi() {
        return SOURCE_AI.equals(source);
    }
}
