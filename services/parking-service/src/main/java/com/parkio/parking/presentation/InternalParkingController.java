package com.parkio.parking.presentation;

import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.application.command.SearchNearbyQuery;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.presentation.dto.InternalNearbySpotResponse;
import com.parkio.parking.presentation.dto.InternalSpotSubmitterCheckResponse;
import com.parkio.parking.presentation.dto.MediaUsageRequest;
import com.parkio.parking.presentation.dto.MediaUsageResponse;
import io.swagger.v3.oas.annotations.Hidden;
import jakarta.validation.Valid;
import java.util.List;
import java.util.UUID;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * Service-to-service parking API. Not part of the public surface: the gateway only routes
 * {@code /api/v1/**}, so {@code /internal/**} is unreachable from outside, and the
 * {@link com.parkio.parking.infrastructure.web.GatewayAuthFilter} still requires the shared
 * {@code X-Gateway-Auth} secret on these paths.
 */
@Hidden
@RestController
@RequestMapping("/internal/parking")
public class InternalParkingController {

    private static final String USER_ID_HEADER = "X-User-Id";

    private final ParkingApplicationService parkingService;

    public InternalParkingController(ParkingApplicationService parkingService) {
        this.parkingService = parkingService;
    }

    /**
     * Whether the user in {@code X-User-Id} submitted the spot (#808). moderation-service asks
     * before it records a review-queue decision, or a decision on a spot case that does not carry
     * the owner's id: a moderator may not decide on a spot they submitted. Answers yes or no,
     * never the owner id; an unknown spot is {@code 404 SPOT_NOT_FOUND}.
     */
    @GetMapping("/spots/{spotId}/submitter-check")
    public InternalSpotSubmitterCheckResponse checkSubmitter(
            @PathVariable("spotId") UUID spotId,
            @RequestHeader(value = USER_ID_HEADER, required = false) String userId) {
        return new InternalSpotSubmitterCheckResponse(
                spotId, parkingService.isSpotSubmittedBy(spotId, requireUserId(userId)));
    }

    /**
     * The spots the public nearby search lists, for the check notification-service makes before a Smart
     * Return user's expected return (PC-1). The place is the person's saved home and they searched
     * nothing, so the call names no user and leaves no search log row. Same limits as the public search.
     */
    @GetMapping("/spots/nearby")
    public List<InternalNearbySpotResponse> searchNearby(
            @RequestParam("lat") double lat,
            @RequestParam("lng") double lng,
            @RequestParam(value = "radius", required = false) Double radius,
            @RequestParam(value = "limit", required = false) Integer limit) {
        return parkingService.searchNearby(SearchNearbyQuery.automaticLookup(lat, lng, radius, limit)).stream()
                .map(InternalNearbySpotResponse::from)
                .toList();
    }

    /**
     * Which of the given photos a spot uses (any spot whose status is not {@code REVIEW_FAILED}).
     * media-service asks before it deletes a photo that never became a spot, and keeps every photo
     * without a clear answer. At most 200 ids; more, a missing list or a null id is a 400.
     */
    @PostMapping("/media-usage")
    public MediaUsageResponse mediaUsage(@Valid @RequestBody MediaUsageRequest request) {
        return new MediaUsageResponse(List.copyOf(parkingService.findMediaIdsInUse(request.mediaIds())));
    }

    private static UUID requireUserId(String headerValue) {
        if (headerValue == null || headerValue.isBlank()) {
            throw new ParkingException(ParkingErrorCode.MISSING_USER_ID, "Missing user id.");
        }
        try {
            return UUID.fromString(headerValue.trim());
        } catch (IllegalArgumentException ex) {
            throw new ParkingException(ParkingErrorCode.MISSING_USER_ID, "Invalid user id.");
        }
    }
}
