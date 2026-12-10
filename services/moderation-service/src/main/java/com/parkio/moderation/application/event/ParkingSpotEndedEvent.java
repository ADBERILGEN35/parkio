package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the fields moderation reads from parking-service's {@code ParkingSpotExpired},
 * {@code ParkingSpotMarkedFilled} and {@code ParkingSpotClaimed} (event-contracts.md): which spot
 * ended and when. {@code reason} is the expiry's optional reason (for example
 * {@code OWNER_SUSPENDED}); the other two events carry none. The owner and claimer ids are not
 * mirrored: moderation does not need them here.
 */
public record ParkingSpotEndedEvent(
        UUID eventId,
        UUID parkingSpotId,
        String reason,
        Instant occurredAt) {
}
