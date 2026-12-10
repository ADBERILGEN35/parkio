package com.parkio.gateway.application.waitlist;

import java.time.Duration;

public class WaitlistRateLimitExceededException extends RuntimeException {

    private final Duration retryAfter;
    private final boolean tokenAttempt;

    public WaitlistRateLimitExceededException() {
        this(null);
    }

    /** {@code retryAfter}: until the window that refused the attempt ends; null when unknown. */
    public WaitlistRateLimitExceededException(Duration retryAfter) {
        this(retryAfter, false);
    }

    private WaitlistRateLimitExceededException(Duration retryAfter, boolean tokenAttempt) {
        super(tokenAttempt ? "Waitlist confirm/unsubscribe rate limit exceeded." : "Waitlist submission rate limit exceeded.");
        this.retryAfter = retryAfter;
        this.tokenAttempt = tokenAttempt;
    }

    /** A confirm or unsubscribe attempt over its own limit (not a submission). */
    public static WaitlistRateLimitExceededException forTokenAttempt(Duration retryAfter) {
        return new WaitlistRateLimitExceededException(retryAfter, true);
    }

    public Duration retryAfter() {
        return retryAfter;
    }

    public boolean tokenAttempt() {
        return tokenAttempt;
    }
}
