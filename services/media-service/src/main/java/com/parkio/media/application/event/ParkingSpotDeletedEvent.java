package com.parkio.media.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * The fields of parking-service's {@code ParkingSpotDeleted} (parkio.parking.spot) this service reads: an
 * ended spot was deleted by parking's retention, and its photo goes with it. A local copy of the contract,
 * never a shared model.
 */
public record ParkingSpotDeletedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID mediaId,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotDeleted";
}
