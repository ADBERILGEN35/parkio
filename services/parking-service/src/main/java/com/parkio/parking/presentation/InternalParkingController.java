package com.parkio.parking.presentation;

import com.parkio.parking.application.ParkingApplicationService;
import com.parkio.parking.domain.exception.ParkingErrorCode;
import com.parkio.parking.domain.exception.ParkingException;
import com.parkio.parking.presentation.dto.InternalSpotSubmitterCheckResponse;
import io.swagger.v3.oas.annotations.Hidden;
import java.util.UUID;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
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
