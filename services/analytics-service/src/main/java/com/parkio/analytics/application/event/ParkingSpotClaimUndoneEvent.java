package com.parkio.analytics.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotClaimUndone} payload (event-contracts.md): a claim
 * undone inside its undo window. {@code claimedAt} is when the undone claim was made.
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
