package com.parkio.auth.application;

import java.time.Duration;

/** Rate limiter for email-verification resend requests. */
public interface VerificationResendLimiter {

    boolean tryAcquire(String normalizedEmail);

    /** How long the running cooldown of the address still lasts; zero when none is running. */
    Duration retryAfter(String normalizedEmail);

    /** Gives the cooldown back when the request it was taken for delivered nothing. */
    void release(String normalizedEmail);
}
