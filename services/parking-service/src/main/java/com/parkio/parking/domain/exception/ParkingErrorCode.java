package com.parkio.parking.domain.exception;

/** Stable, domain-level error codes for parking operations (mapped to HTTP in presentation). */
public enum ParkingErrorCode {
    SPOT_NOT_FOUND,
    ILLEGAL_SPOT_REJECTED,
    OWNER_CANNOT_VERIFY,
    OWNER_CANNOT_CLAIM,
    ALREADY_VERIFIED,
    SPOT_NOT_VERIFIABLE,
    SPOT_NOT_CLAIMABLE,
    /** The caller claimed this spot before and gave it back: they may not claim it again. */
    SPOT_ALREADY_GIVEN_BACK,
    /** The caller claimed as many spots as an account may in an hour or a day. */
    CLAIM_LIMIT_REACHED,
    /** The owner's spot was taken, rejected or failed its review: there is nothing left to withdraw. */
    SPOT_NOT_WITHDRAWABLE,
    SPOT_EXPIRED,
    PARKING_SESSION_NOT_FOUND,
    PARKING_SESSION_NOT_ACTIVE,
    /** Owner attempted to delete an ACTIVE session; only COMPLETED/CANCELLED may be deleted. */
    PARKING_SESSION_NOT_TERMINAL,
    ACTIVE_PARKING_SESSION_EXISTS,
    INVALID_PARKING_SESSION_CURSOR,
    MISSING_USER_ID,
    /** Tombstoned / erased account cannot acquire new user-linked parking data (N-07). */
    FORBIDDEN,
    MEDIA_ACCESS_UNAVAILABLE,
    /** The referenced media is missing or has not passed media-service safety checks (not READY). */
    MEDIA_NOT_READY,
    /**
     * media-service has no photo with the referenced id for this owner (deleted, cleaned up, never
     * theirs): the client uploads the photo again.
     */
    MEDIA_UNAVAILABLE,
    /** A spot uses up the referenced media: one photo makes one spot, unless its review failed. */
    MEDIA_ALREADY_USED,
    /** WP-SPA-05 recommendations feature flag is off. */
    RECOMMENDATIONS_DISABLED,
    INVALID_DESTINATION,
    INVALID_RECOMMENDATION_RADIUS,
    INVALID_RECOMMENDATION_LIMIT,
    INVENTORY_SELECTION_REQUIRED,
    /** Both requested recommendation inventories failed. */
    RECOMMENDATION_INVENTORIES_UNAVAILABLE,
    /** WP-SPA-14B ranking evaluation token not found. */
    RANKING_EVALUATION_NOT_FOUND,
    /** WP-SPA-14B ranking evaluation token expired. */
    RANKING_EVALUATION_EXPIRED,
    /** WP-SPA-14B invalid ranking evaluation outcome payload. */
    INVALID_RANKING_EVALUATION_OUTCOME
}
