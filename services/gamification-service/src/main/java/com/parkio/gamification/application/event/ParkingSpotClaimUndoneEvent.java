package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotClaimUndone} payload (topic
 * {@code parkio.parking.spot}): the claimer took back a mistaken claim inside the undo window, so
 * the claim's rewards are reversed once. Contracts are duplicated, never shared (ai-context/01).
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
