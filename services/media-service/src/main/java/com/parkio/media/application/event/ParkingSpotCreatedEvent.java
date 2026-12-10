package com.parkio.media.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * The fields of parking-service's {@code ParkingSpotCreated} (parkio.parking.spot) this service reads:
 * the spot now uses the photo. A local copy of the contract, never a shared model.
 */
public record ParkingSpotCreatedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID mediaId,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotCreated";
}
