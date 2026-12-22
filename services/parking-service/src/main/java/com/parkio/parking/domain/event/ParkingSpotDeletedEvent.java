package com.parkio.parking.domain.event;

import java.time.Instant;
import java.util.UUID;

/**
 * An ended spot was deleted by the retention, with its status history and its verifications: nothing can be
 * asked about it any more. media-service deletes the photo it used. It names no user.
 *
 * @param mediaId the photo the spot referenced; null when the owner's erasure had removed it
 */
public record ParkingSpotDeletedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID mediaId,
        Instant occurredAt) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotDeleted";

    /**
     * A new eventId for each deletion: a spot that a database restore brought back is deleted again, and
     * media-service, which may have kept the photo for it meanwhile, must not take that for a repeated event.
     */
    public static ParkingSpotDeletedEvent of(UUID parkingSpotId, UUID mediaId, Instant occurredAt) {
        return new ParkingSpotDeletedEvent(UUID.randomUUID(), parkingSpotId, mediaId, occurredAt);
    }

    @Override
    public UUID aggregateId() {
        return parkingSpotId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
