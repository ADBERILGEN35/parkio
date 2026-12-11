package com.parkio.parking.presentation.dto;

import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.List;

/**
 * Anonymous public discovery envelope. Hidden municipal facilities are never
 * included as rows — only totals/aggregates. {@code communitySpotCountInScope}
 * is always {@code null} on this surface (withheld, not a factual zero): publishing
 * exact community counts under free lat/lng/radius enabled PA-06 differencing.
 *
 * <p>{@code generatedAt} (additive) is the server's clock when the answer was built. The answer may be
 * served from a browser cache for a while ({@code Cache-Control: private, max-age=30,
 * stale-while-revalidate=120}), so a client shows its age from this instant, not from when it read it.
 */
public record PublicExploreDiscoveryResponse(
        List<PublicExploreFacilityResponse> facilities,
        long municipalTotalInScope,
        long municipalHiddenCount,
        Integer communitySpotCountInScope,
        @Schema(description = "When the server built this answer (ISO-8601 instant, server clock).",
                type = "string", format = "date-time")
        Instant generatedAt) {}
