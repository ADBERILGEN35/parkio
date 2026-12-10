package com.parkio.parking.domain.event;

import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when a spot's validity window elapses and it is marked expired, or when a published spot is
 * ended early for a {@code reason} ({@link #REASON_OWNER_SUSPENDED}). {@code reason} is null for an
 * ordinary expiry.
 */
public record ParkingSpotExpiredEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        ParkingSpotStatus status,
        Instant occurredAt,
        String reason) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotExpired";

    /** The owner's account was suspended; nobody is told and nothing is charged for this ending. */
    public static final String REASON_OWNER_SUSPENDED = "OWNER_SUSPENDED";

    public ParkingSpotExpiredEvent(UUID eventId, UUID parkingSpotId, UUID ownerUserId,
                                   ParkingSpotStatus status, Instant occurredAt) {
        this(eventId, parkingSpotId, ownerUserId, status, occurredAt, null);
    }

    public static ParkingSpotExpiredEvent of(ParkingSpot spot, Instant occurredAt) {
        return of(spot, occurredAt, null);
    }

    public static ParkingSpotExpiredEvent of(ParkingSpot spot, Instant occurredAt, String reason) {
        return new ParkingSpotExpiredEvent(UUID.randomUUID(), spot.id(), spot.ownerUserId(),
                spot.status(), occurredAt, reason);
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
