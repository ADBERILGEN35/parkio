package com.parkio.parking.domain.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Emitted once when a claim is taken back inside the undo window: the claimer cancelled the parking
 * record of the claim, and the spot is listed again with its original expiry. gamification-service
 * reverses the claim's rewards on it.
 *
 * @param claimedAt when the claim that is taken back was made (its parking record's start)
 */
public record ParkingSpotClaimUndoneEvent(
        UUID eventId,
        UUID spotId,
        UUID ownerUserId,
        UUID claimerUserId,
        Instant claimedAt,
        Instant occurredAt) implements ParkingEvent {

    public static final String TYPE = "ParkingSpotClaimUndone";

    public static ParkingSpotClaimUndoneEvent of(UUID spotId, UUID ownerUserId, UUID claimerUserId,
                                                 Instant claimedAt, Instant occurredAt) {
        return new ParkingSpotClaimUndoneEvent(UUID.randomUUID(), spotId, ownerUserId, claimerUserId,
                claimedAt, occurredAt);
    }

    @Override
    public UUID aggregateId() {
        return spotId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
