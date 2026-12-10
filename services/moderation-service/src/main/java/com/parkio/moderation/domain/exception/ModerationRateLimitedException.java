package com.parkio.moderation.domain.exception;

import java.time.Duration;
import java.util.Objects;

/**
 * A {@link ModerationErrorCode#RATE_LIMITED} refusal that says how long until the user may try again, answered
 * as {@code 429} with a {@code Retry-After} header.
 */
public class ModerationRateLimitedException extends ModerationException {

    private final Duration retryAfter;

    public ModerationRateLimitedException(String message, Duration retryAfter) {
        super(ModerationErrorCode.RATE_LIMITED, message);
        this.retryAfter = Objects.requireNonNull(retryAfter, "retryAfter");
    }

    /** How long until the next attempt can succeed. */
    public Duration retryAfter() {
        return retryAfter;
    }
}
