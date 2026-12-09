package com.parkio.media.domain.exception;

import java.time.Duration;
import java.util.Optional;

/** Domain exception carrying a {@link MediaErrorCode}; translated to HTTP in presentation. */
public class MediaException extends RuntimeException {

    private final MediaErrorCode errorCode;
    private final Duration retryAfter;

    public MediaException(MediaErrorCode errorCode) {
        this(errorCode, errorCode.name());
    }

    public MediaException(MediaErrorCode errorCode, String message) {
        this(errorCode, message, null);
    }

    /** For a refusal that ends by itself: {@code retryAfter} is how long until the request can succeed. */
    public MediaException(MediaErrorCode errorCode, String message, Duration retryAfter) {
        super(message);
        this.errorCode = errorCode;
        this.retryAfter = retryAfter;
    }

    public MediaErrorCode errorCode() {
        return errorCode;
    }

    /** How long until the same request can succeed, where the refusal knows it. */
    public Optional<Duration> retryAfter() {
        return Optional.ofNullable(retryAfter);
    }
}
