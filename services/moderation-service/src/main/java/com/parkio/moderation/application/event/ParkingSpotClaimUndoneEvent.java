package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the fields moderation reads from parking-service's {@code ParkingSpotClaimUndone}
 * (event-contracts.md): a claim of the spot was taken back, so the spot did not end by it.
 */
public record ParkingSpotClaimUndoneEvent(
        UUID eventId,
        UUID spotId,
        Instant occurredAt) {
}
