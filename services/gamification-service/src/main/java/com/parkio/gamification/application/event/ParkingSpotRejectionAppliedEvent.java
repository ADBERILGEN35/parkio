package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotRejectionApplied} payload
 * (event-contracts.md): published once per rejection that really ended a spot. Contracts are
 * duplicated, never shared (ai-context/01). {@code reasonCode} is not read here.
 *
 * <p>{@code appliedAfterEnd} (additive, absent before) marks a moderator's case rejection of a
 * published spot that had already expired or been taken; it is charged exactly like a live one,
 * so it is not read either.
 *
 * <p>{@code wasPublished} (C17, additive) is false when the spot was rejected before other users
 * could see it; such a rejection costs the owner nothing. Absent (an older parking image) counts as
 * true.
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        String source,
        String reasonCode,
        Boolean appliedAfterEnd,
        Instant occurredAt,
        Boolean wasPublished) {

    public static final String TYPE = "ParkingSpotRejectionApplied";
    public static final String SOURCE_MODERATOR = "MODERATOR";

    /** The payload of a producer older than C17 (no {@code wasPublished}). */
    public ParkingSpotRejectionAppliedEvent(UUID eventId, UUID parkingSpotId, UUID ownerUserId, String source,
                                            String reasonCode, Boolean appliedAfterEnd, Instant occurredAt) {
        this(eventId, parkingSpotId, ownerUserId, source, reasonCode, appliedAfterEnd, occurredAt, null);
    }

    public boolean byModerator() {
        return SOURCE_MODERATOR.equals(source);
    }

    /** Whether the rejected spot was published; absent counts as true (C17). */
    public boolean spotWasPublished() {
        return !Boolean.FALSE.equals(wasPublished);
    }
}
