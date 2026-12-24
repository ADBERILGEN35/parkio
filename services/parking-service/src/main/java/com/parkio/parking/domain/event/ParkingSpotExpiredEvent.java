package com.parkio.parking.domain.event;

import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.domain.SpotEndReason;
import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when a spot's validity window elapses and it is marked expired, or when a spot is ended early for
 * a {@code reason}: {@link #REASON_OWNER_SUSPENDED} (a published spot) or {@link #REASON_WITHDRAWN_BY_OWNER}
 * (a published spot, or one still waiting for its review). {@code reason} is null for an ordinary expiry.
 * {@code previousStatus} is the status the spot had until then: moderation-service closes the case of a spot
 * that was never published.
 */
public record ParkingSpotExpiredEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        ParkingSpotStatus status,
        ParkingSpotStatus previousStatus,
        Instant occurredAt,
        String reason) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotExpired";

    /** The owner's account was suspended; nobody is told and nothing is charged for this ending. */
    public static final String REASON_OWNER_SUSPENDED = "OWNER_SUSPENDED";

    /** The owner took the spot back; nobody is told, points already given stay. */
    public static final String REASON_WITHDRAWN_BY_OWNER = SpotEndReason.WITHDRAWN_BY_OWNER.name();

    public ParkingSpotExpiredEvent(UUID eventId, UUID parkingSpotId, UUID ownerUserId,
                                   ParkingSpotStatus status, Instant occurredAt) {
        this(eventId, parkingSpotId, ownerUserId, status, null, occurredAt, null);
    }

    public static ParkingSpotExpiredEvent of(ParkingSpot spot, ParkingSpotStatus previousStatus, Instant occurredAt) {
        return of(spot, previousStatus, occurredAt, null);
    }

    public static ParkingSpotExpiredEvent of(ParkingSpot spot, ParkingSpotStatus previousStatus, Instant occurredAt,
                                             String reason) {
        return new ParkingSpotExpiredEvent(UUID.randomUUID(), spot.id(), spot.ownerUserId(),
                spot.status(), previousStatus, occurredAt, reason);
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
