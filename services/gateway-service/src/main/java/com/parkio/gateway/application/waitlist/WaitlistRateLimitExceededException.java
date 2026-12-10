package com.parkio.gateway.application.waitlist;

import java.time.Duration;

public class WaitlistRateLimitExceededException extends RuntimeException {

    private final Duration retryAfter;

    public WaitlistRateLimitExceededException() {
        this(null);
    }

    /** {@code retryAfter}: until the window that refused the attempt ends; null when unknown. */
    public WaitlistRateLimitExceededException(Duration retryAfter) {
        super("Waitlist submission rate limit exceeded.");
        this.retryAfter = retryAfter;
    }

    public Duration retryAfter() {
        return retryAfter;
    }
}
