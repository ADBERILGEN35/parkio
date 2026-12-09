package com.parkio.aivalidation.presentation.dto;

import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Null;
import java.util.UUID;

/**
 * Moderator/admin request to run a manual validation of one media object. The result is
 * never linked to a spot: parking-service and moderation-service act on a result that names
 * a spot, and the caller's choice of pair is not evidence that the photo belongs to it. A
 * request that still names {@code parkingSpotId} is refused rather than silently unlinked.
 */
public record ManualValidationRequest(
        @NotNull UUID mediaId,
        @Null(message = "must not be set: a manual validation is never linked to a spot")
        UUID parkingSpotId) {
}
