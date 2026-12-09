package com.parkio.media.presentation.dto;

import com.parkio.media.application.result.MediaAccessUrl;
import java.time.Instant;
import java.util.UUID;

/**
 * A short-lived presigned GET URL for viewing a media object. Generated per
 * authorized request and never persisted; carries no bucket/object-key fields.
 * {@code variant} names the copy the URL serves ({@code original} or {@code small}):
 * a photo without a small copy answers a request for one with the original.
 */
public record MediaAccessUrlResponse(UUID mediaId, String accessUrl, Instant expiresAt, String variant) {

    public static MediaAccessUrlResponse from(MediaAccessUrl accessUrl) {
        return new MediaAccessUrlResponse(accessUrl.mediaId(), accessUrl.url(), accessUrl.expiresAt(),
                accessUrl.variant().wireName());
    }
}
