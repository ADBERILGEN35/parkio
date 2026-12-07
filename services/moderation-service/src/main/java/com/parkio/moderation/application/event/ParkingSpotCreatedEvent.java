package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotCreated} payload (event-contracts.md): a user
 * shared a spot. moderation-service keeps only who owns the spot and when it was created
 * ({@code spot_owners}, #841), so that the owner's account erasure can find the spot, which an AI
 * result or a report opens a case about without an owner id. Only the fields moderation uses are
 * mirrored; the location, the photo id and the initial status are not.
 */
public record ParkingSpotCreatedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID ownerUserId,
        Instant occurredAt) {
}
