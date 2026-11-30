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
    INVALID_APPEAL_STATE
}
