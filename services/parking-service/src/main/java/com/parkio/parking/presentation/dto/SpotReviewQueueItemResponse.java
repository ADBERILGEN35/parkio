package com.parkio.parking.presentation.dto;

import com.parkio.parking.application.result.SpotReviewQueueItem;
import com.parkio.parking.domain.ParkingSpot;
import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * A spot in the moderation review queue (#808). Privacy-safe like {@link PublicSpotResponse}:
 * no owner id and no internal trust signals. {@code createdAt} is the submission time the
 * queue measures age from; {@code publishableUntil} is the first instant at which an
 * approval no longer publishes the spot (it fails as stale instead). {@code submittedByYou}
 * is true when the moderator reading the queue submitted the spot: moderation-service refuses
 * their decision on it, so the queue offers none.
 */
public record SpotReviewQueueItemResponse(
        UUID id,
        UUID mediaId,
        double latitude,
        double longitude,
        String addressText,
        String description,
        boolean manualLocationEdited,
        List<String> suitableVehicleTypes,
        String parkingContext,
        String legalStatus,
        List<String> violationReasons,
        String status,
        Instant createdAt,
        Instant publishableUntil,
        boolean submittedByYou) {

    public static SpotReviewQueueItemResponse from(SpotReviewQueueItem item) {
        ParkingSpot s = item.spot();
        return new SpotReviewQueueItemResponse(
                s.id(), s.mediaId(), s.latitude(), s.longitude(), s.addressText(), s.description(),
                s.manualLocationEdited(), s.suitableVehicleTypes().stream().map(Enum::name).sorted().toList(),
                s.parkingContext().name(), s.legalStatus().name(),
                s.violationReasons().stream().map(Enum::name).sorted().toList(),
                s.status().name(), s.createdAt(), item.publishableUntil(), item.submittedByRequester());
    }
}
