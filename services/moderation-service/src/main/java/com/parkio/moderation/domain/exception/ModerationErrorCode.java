package com.parkio.moderation.domain.exception;

/** Stable, domain-level error codes (mapped to HTTP in presentation). */
public enum ModerationErrorCode {
    MISSING_USER_ID,
    FORBIDDEN,
    CASE_NOT_FOUND,
    APPEAL_NOT_FOUND,
    DUPLICATE_REPORT,
    DUPLICATE_APPEAL,
    CASE_NOT_RESOLVED,
    /** The decision is not one against the user (e.g. {@code RESTORE_USER}), so it cannot be appealed. */
    CASE_NOT_APPEALABLE,
    INVALID_CASE_STATE,
    INVALID_APPEAL_STATE,
    /** A moderator tried to decide on a spot they submitted (#808); the decision is refused. */
    OWN_SPOT_DECISION,
    /** A moderator or admin tried to take or decide a case, or an appeal, about their own account. */
    OWN_CASE_DECISION,
    /**
     * parking-service could not say whether the moderator submitted the spot, so the decision is
     * refused rather than recorded without that check; the moderator can try again.
     */
    PARKING_UNAVAILABLE,
    /**
     * The spot's review ended in parking-service before a moderator decided (#814): its case is
     * {@code EXPIRED} and the decision is refused, because parking-service would ignore it.
     */
    CASE_EXPIRED,
    /** parking-service does not know the spot a review decision names. */
    SPOT_NOT_FOUND,
    /** Another moderator holds the case; assigning it needs an explicit take-over. */
    CASE_ASSIGNED,
    /**
     * The user already filed as many reports as the report window allows (owner decision D-P6); answered with
     * {@code Retry-After}, see {@link ModerationRateLimitedException}.
     */
    RATE_LIMITED,
    /** The reported spot ended longer ago than an ended spot can still be reported (owner decision D-P6). */
    SPOT_REPORT_WINDOW_CLOSED,
    /**
     * Nobody can tell who shared the spot (PG-18): it was created before moderation-service recorded owners (V20), or
     * the account was erased. No case about its sharer can be opened from it.
     */
    SPOT_OWNER_UNKNOWN
}
