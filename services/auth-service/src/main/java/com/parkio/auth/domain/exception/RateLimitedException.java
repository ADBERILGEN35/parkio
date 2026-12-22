package com.parkio.auth.domain.exception;

import java.time.Duration;
import java.util.Objects;

/** A request repeated before its cooldown ended; answered as 429 {@code RATE_LIMITED} with {@code Retry-After}. */
public class RateLimitedException extends AuthException {

    private final Duration retryAfter;

    public RateLimitedException(String message, Duration retryAfter) {
        super(AuthErrorCode.RATE_LIMITED, message);
        this.retryAfter = Objects.requireNonNull(retryAfter, "retryAfter");
    }

    /** How long the caller still has to wait; zero when it has just ended. */
    public Duration retryAfter() {
        return retryAfter;
    }
}
