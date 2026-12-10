package com.parkio.analytics.domain.exception;

/** Domain exception carrying an {@link AnalyticsErrorCode}; translated to HTTP in presentation. */
public class AnalyticsException extends RuntimeException {

    private final AnalyticsErrorCode errorCode;
    private final String field;

    public AnalyticsException(AnalyticsErrorCode errorCode) {
        this(errorCode, errorCode.name());
    }

    public AnalyticsException(AnalyticsErrorCode errorCode, String message) {
        this(errorCode, message, null);
    }

    /** {@code field} names the request parameter at fault, or null. */
    public AnalyticsException(AnalyticsErrorCode errorCode, String message, String field) {
        super(message);
        this.errorCode = errorCode;
        this.field = field;
    }

    public AnalyticsErrorCode errorCode() {
        return errorCode;
    }

    public String field() {
        return field;
    }
}
