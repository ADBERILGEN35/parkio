package com.parkio.analytics.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotRejectionApplied} payload
 * (event-contracts.md): published once per rejection that really ended a spot, by the AI gate
 * or by a moderator. Contracts are duplicated, never shared (ai-context/01).
 */
public record ParkingSpotRejectionAppliedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        String source,
        String reasonCode,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotRejectionApplied";
}
