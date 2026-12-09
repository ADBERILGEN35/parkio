package com.parkio.media.domain.exception;

/** Stable, domain-level error codes for media operations (mapped to HTTP in presentation). */
public enum MediaErrorCode {
    MEDIA_NOT_FOUND,
    /** The owner already has this file, but it is not servable; a servable one is returned instead. */
    DUPLICATE_MEDIA,
    UNSUPPORTED_MEDIA_TYPE,
    FILE_TOO_LARGE,
    EMPTY_FILE,
    /** The image bytes could not be decoded or exceeded safe pixel/dimension limits. */
    INVALID_IMAGE,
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
    /** The account reached its daily upload limit; nothing was scanned or stored (mapped to 429). */
    RATE_LIMITED
}
