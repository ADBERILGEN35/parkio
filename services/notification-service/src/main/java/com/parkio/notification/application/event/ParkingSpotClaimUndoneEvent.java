package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotClaimUndone} payload (event-contracts.md): the driver who
 * claimed the spot took the claim back inside the undo window, so the spot is listed again. gamification-service
 * takes back the claim's rewards and names this event as the related event of what it takes back. Contracts are
 * duplicated, never shared (ai-context/01).
 */
public record ParkingSpotClaimUndoneEvent(
        UUID eventId,
        UUID spotId,
        UUID ownerUserId,
        UUID claimerUserId,
        Instant claimedAt,
        Instant occurredAt) {

    public static final String TYPE = "ParkingSpotClaimUndone";
}
