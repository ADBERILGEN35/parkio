package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the fields notification-service reads from parking-service's {@code ParkingSpotActivated}
 * (event-contracts.md): the owner's share passed the AI gate or a moderator approved it, so it is published.
 * parking-service writes it once per spot, when the spot leaves its pending status.
 */
public record ParkingSpotActivatedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotActivated";

    /**
     * Refuses a payload that breaks the contract, so the record is retried and dead-lettered rather than read as
     * the publication of nobody's spot.
     */
    public void requireValid() {
        if (eventId == null || parkingSpotId == null || ownerUserId == null) {
            throw new IllegalArgumentException(TYPE + " needs eventId, parkingSpotId and ownerUserId");
        }
    }
}
