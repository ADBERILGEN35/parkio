package com.parkio.analytics.domain.exception;

/** Stable, domain-level error codes (mapped to HTTP in presentation). */
public enum AnalyticsErrorCode {
    MISSING_USER_ID,
    FORBIDDEN,
    /**
     * A request value the endpoint does not accept, such as an inverted or too long date range; the
     * exception names the parameter.
     */
    INVALID_REQUEST
}
