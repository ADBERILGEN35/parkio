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
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        String source,
        String reasonCode,
        Boolean appliedAfterEnd,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotRejectionApplied";
    public static final String SOURCE_MODERATOR = "MODERATOR";

    public boolean byModerator() {
        return SOURCE_MODERATOR.equals(source);
    }
}
