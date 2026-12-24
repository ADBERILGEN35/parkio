package com.parkio.media.domain.exception;

/** Stable, domain-level error codes for media operations (mapped to HTTP in presentation). */
public enum MediaErrorCode {
    MEDIA_NOT_FOUND,
    /** The owner already has this file, but it was rejected; one that is usable is returned instead. */
    DUPLICATE_MEDIA,
    UNSUPPORTED_MEDIA_TYPE,
    FILE_TOO_LARGE,
    EMPTY_FILE,
    /** The image bytes could not be decoded or exceeded safe pixel/dimension limits. */
    INVALID_IMAGE,
    /**
     * A JPEG stored in several scans that is intact, but too large or in too many scans to decode
     * within what one upload is given; made smaller or saved again it is accepted (mapped to 422).
     */
    PROGRESSIVE_IMAGE_TOO_LARGE,
    /** The image is intact, but its shorter side is below the configured minimum (mapped to 422). */
    IMAGE_TOO_SMALL,
    /** Claimed parking region coordinates are missing, incomplete, or out of bounds. */
    INVALID_CLAIMED_REGION,
    MISSING_USER_ID,
    /** The uploaded bytes failed the malware scan (mapped to 422). */
    MEDIA_INFECTED,
    /** The malware scan could not be completed; upload fails closed (mapped to 503). */
    MEDIA_SCAN_UNAVAILABLE,
    /** The owner's account is erased or being erased; media writes are refused (mapped to 403). */
    ACCOUNT_ERASED,
    /** The upload cannot be taken right now and nothing was stored; retry later (mapped to 503). */
    SERVICE_UNAVAILABLE,
    /**
     * The account reached its daily upload limit; nothing was stored (mapped to 429, with the
     * time until a place comes free).
     */
    MEDIA_QUOTA_EXCEEDED,
    /**
     * The account made too many upload attempts within an hour; the photo was not looked at (mapped to
     * 429, with the time until the next attempt). The gateway's limiter answers with the same code.
     */
    RATE_LIMITED,
    /**
     * The photo belongs to a parking spot (or parking-service says a spot uses it), so the owner may
     * not delete it (mapped to 409). Account erasure does not go through this check.
     */
    MEDIA_IN_USE
}
