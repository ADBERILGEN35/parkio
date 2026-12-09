package com.parkio.parking.presentation.dto;

import com.parkio.parking.application.result.SpotMediaAccess;
import io.swagger.v3.oas.annotations.media.Schema;
import java.time.Instant;
import java.util.UUID;

/**
 * Short-lived signed URL for a spot's photo. Only the signed URL and its expiry
 * are exposed — no bucket, object key or other storage internals. Clients
 * re-request the URL after {@code expiresAt}. {@code variant} names the copy the URL serves
 * ({@code original} or {@code small}); a photo without a small copy is served as the original.
 */
public record SpotMediaAccessUrlResponse(UUID spotId, UUID mediaId, String accessUrl, Instant expiresAt,
                                         @Schema(allowableValues = {"original", "small"}) String variant) {

    public static SpotMediaAccessUrlResponse from(SpotMediaAccess access) {
        return new SpotMediaAccessUrlResponse(access.spotId(), access.mediaId(), access.accessUrl(),
                access.expiresAt(), access.variant().wireName());
    }
}
