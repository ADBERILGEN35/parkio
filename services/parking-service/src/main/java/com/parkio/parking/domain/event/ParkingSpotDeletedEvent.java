package com.parkio.parking.domain.event;

import java.nio.charset.StandardCharsets;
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

    /** The eventId is fixed per spot, so a spot deleted again after a restore reaches each consumer once. */
    public static ParkingSpotDeletedEvent of(UUID parkingSpotId, UUID mediaId, Instant occurredAt) {
        UUID eventId = UUID.nameUUIDFromBytes((TYPE + "|" + parkingSpotId).getBytes(StandardCharsets.UTF_8));
        return new ParkingSpotDeletedEvent(eventId, parkingSpotId, mediaId, occurredAt);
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
