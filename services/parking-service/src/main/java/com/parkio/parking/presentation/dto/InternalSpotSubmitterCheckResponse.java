package com.parkio.parking.presentation.dto;

import java.util.UUID;

/**
 * Answer of {@code GET /internal/parking/spots/{spotId}/submitter-check} (#808): whether the user
 * named in the request submitted the spot. Carries no owner id.
 */
public record InternalSpotSubmitterCheckResponse(UUID spotId, boolean submittedByUser) {
}
