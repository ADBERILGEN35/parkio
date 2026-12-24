package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the fields moderation reads from parking-service's {@code ParkingSpotExpired},
 * {@code ParkingSpotMarkedFilled} and {@code ParkingSpotClaimed} (event-contracts.md): which spot
 * ended and when. {@code reason} is the expiry's optional reason (for example
 * {@code OWNER_SUSPENDED}) and {@code previousStatus} the status the spot had until then, null from an
 * older parking-service; the other two events carry neither. The owner and claimer ids are not
 * mirrored: moderation does not need them here.
 */
public record ParkingSpotEndedEvent(
        UUID eventId,
        UUID parkingSpotId,
        String previousStatus,
        String reason,
        Instant occurredAt) {

    /** Whether the spot still waited for its review, so that it was never published. */
    public boolean neverPublished() {
        return "PENDING_VALIDATION".equals(previousStatus) || "PENDING_REVIEW".equals(previousStatus);
    }
}
