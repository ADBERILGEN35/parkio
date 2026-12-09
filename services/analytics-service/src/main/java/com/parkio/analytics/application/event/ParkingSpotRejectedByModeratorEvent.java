package com.parkio.analytics.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code ParkingSpotRejectedByModerator} payload
 * (event-contracts.md). {@code ownerUserId} is optional by contract.
 */
public record ParkingSpotRejectedByModeratorEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        UUID moderatorUserId,
        UUID moderationCaseId,
        String reason,
        Instant occurredAt) {
}
