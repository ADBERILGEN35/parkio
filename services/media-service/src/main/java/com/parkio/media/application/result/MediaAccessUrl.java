package com.parkio.media.application.result;

import com.parkio.media.application.MediaVariant;
import java.time.Instant;
import java.util.UUID;

/**
 * A short-lived presigned GET URL for a media object and the copy it serves. Never persisted;
 * carries no bucket/object-key fields beyond what the URL itself needs.
 */
public record MediaAccessUrl(UUID mediaId, String url, Instant expiresAt, MediaVariant variant) {
}
