package com.parkio.parking.presentation.dto;

import com.parkio.parking.application.result.SpotReviewQueueItem;
import com.parkio.parking.domain.ParkingSpot;
import io.swagger.v3.oas.annotations.media.Schema;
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
 *
 * <p>Additive, decided with the server clock when the answer is built, by the rule the approval
 * applies: {@code approvalTooLate} (an approval would no longer publish the spot) and
 * {@code reviewSecondsLeft} (whole seconds left for a publishing approval, rounded down; 0 when too
 * late). A client counts down from them instead of comparing {@code publishableUntil} with its own
 * clock.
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
        boolean submittedByYou,
        @Schema(description = "True when an approval would no longer publish the spot (server clock).")
        boolean approvalTooLate,
        @Schema(description = "Whole seconds left for a publishing approval when the answer was built, "
                + "rounded down; 0 when too late.", minimum = "0")
        long reviewSecondsLeft) {

    public static SpotReviewQueueItemResponse from(SpotReviewQueueItem item) {
        ParkingSpot s = item.spot();
        return new SpotReviewQueueItemResponse(
                s.id(), s.mediaId(), s.latitude(), s.longitude(), s.addressText(), s.description(),
                s.manualLocationEdited(), s.suitableVehicleTypes().stream().map(Enum::name).sorted().toList(),
                s.parkingContext().name(), s.legalStatus().name(),
                s.violationReasons().stream().map(Enum::name).sorted().toList(),
                s.status().name(), s.createdAt(), item.publishableUntil(), item.submittedByRequester(),
                item.approvalTooLate(), item.reviewSecondsLeft());
    }
}
