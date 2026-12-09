package com.parkio.media.application.result;

import com.parkio.media.domain.ClaimedRegion;
import com.parkio.media.domain.MediaFile;
import com.parkio.media.domain.MediaStatus;
import java.util.UUID;

/**
 * Outcome returned to the caller after a successful upload. {@code created} is {@code false} when
 * the owner had already uploaded the same file and that file was returned instead of a new one.
 */
public record MediaUploadResult(
        UUID mediaId,
        MediaStatus status,
        String contentType,
        long fileSize,
        ClaimedRegion claimedRegion,
        boolean created) {

    public static MediaUploadResult created(MediaFile media) {
        return of(media, true);
    }

    public static MediaUploadResult existing(MediaFile media) {
        return of(media, false);
    }

    private static MediaUploadResult of(MediaFile media, boolean created) {
        return new MediaUploadResult(media.id(), media.status(), media.contentType(),
                media.fileSize(), media.claimedRegion(), created);
    }
}
