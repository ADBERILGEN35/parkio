package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotRejectionApplied} payload
 * (event-contracts.md): published once per rejection that really ended a spot. Contracts are
 * duplicated, never shared (ai-context/01). {@code reasonCode} is not read here.
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        String source,
        String reasonCode,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotRejectionApplied";
    public static final String SOURCE_MODERATOR = "MODERATOR";

    public boolean byModerator() {
        return SOURCE_MODERATOR.equals(source);
    }
}
