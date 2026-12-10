package com.parkio.media.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * The fields of parking-service's {@code ParkingSpotReviewFailed} (parkio.parking.spot) this service
 * reads: a spot that failed review no longer holds its photo, which may be shared again. A local copy of
 * the contract, never a shared model.
 */
public record ParkingSpotReviewFailedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID mediaId,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotReviewFailed";
}
