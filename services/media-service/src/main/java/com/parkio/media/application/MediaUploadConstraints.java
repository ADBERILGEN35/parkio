package com.parkio.media.application;

import java.time.Duration;
import java.util.Set;

/**
 * Configurable upload limits, supplied by infrastructure from
 * {@code parkio.media.*}. Kept as a plain value in the application layer so the
 * service has no dependency on Spring configuration types.
 */
public record MediaUploadConstraints(
        Set<String> allowedContentTypes,
        long maxFileSizeBytes,
        int maxImageWidth,
        int maxImageHeight,
        long maxImagePixels,
        int dailyUploadLimit,
        int minImageShortEdge) {

    /** The time span {@link #dailyUploadLimit} is counted over. */
    public static final Duration UPLOAD_LIMIT_WINDOW = Duration.ofHours(24);

    /** Without a minimum size (zero switches the minimum off). */
    public MediaUploadConstraints(Set<String> allowedContentTypes, long maxFileSizeBytes, int maxImageWidth,
                                  int maxImageHeight, long maxImagePixels, int dailyUploadLimit) {
        this(allowedContentTypes, maxFileSizeBytes, maxImageWidth, maxImageHeight, maxImagePixels,
                dailyUploadLimit, 0);
    }

    public boolean allows(String contentType) {
        return contentType != null && allowedContentTypes.contains(contentType);
    }

    public boolean exceedsMaxSize(long size) {
        return size > maxFileSizeBytes;
    }

    /** Whether the daily limit is on; zero or less switches it off. */
    public boolean limitsDailyUploads() {
        return dailyUploadLimit > 0;
    }

    public boolean exceedsImageLimits(int width, int height) {
        if (width <= 0 || height <= 0) {
            return true;
        }
        long pixels = (long) width * (long) height;
        return width > maxImageWidth || height > maxImageHeight || pixels > maxImagePixels;
    }

    /**
     * Whether the shorter side is below the configured minimum; zero or less switches it off. A
     * quarter turn by the EXIF orientation swaps the two sides, so the shorter side of the upright
     * photo is the shorter of the two either way.
     */
    public boolean belowMinimumShortEdge(int width, int height) {
        return minImageShortEdge > 0 && Math.min(width, height) < minImageShortEdge;
    }
}
