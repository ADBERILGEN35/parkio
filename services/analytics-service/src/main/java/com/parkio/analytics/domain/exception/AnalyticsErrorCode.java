package com.parkio.analytics.domain.exception;

/** Stable, domain-level error codes (mapped to HTTP in presentation). */
public enum AnalyticsErrorCode {
    MISSING_USER_ID,
    FORBIDDEN,
    /** A date range whose start is after its end. */
    DATE_RANGE_INVERTED,
    /** A date range longer than the endpoint allows. */
    DATE_RANGE_TOO_LONG
}
