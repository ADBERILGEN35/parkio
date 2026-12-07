package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of parking-service's {@code ParkingSpotReviewFailed} payload (event-contracts.md):
 * the spot moved to its terminal {@code REVIEW_FAILED} state, so it is never published and
 * parking-service ignores any later moderator decision about it. Only the fields moderation
 * uses are mirrored; the owner id is not, because moderation does not need it here.
 *
 * <p>With reason {@code OWNER_ERASED} it is parking-service's one-off re-emission for a spot the
 * erasure sentinel owns (#841): the spot may be in any closed status, {@code occurredAt} is when its
 * status history recorded its end and {@code mediaId} is absent.
 */
public record ParkingSpotReviewFailedEvent(
        UUID eventId,
        UUID parkingSpotId,
        UUID mediaId,
        String previousStatus,
        String reason,
        Instant occurredAt) {
}
