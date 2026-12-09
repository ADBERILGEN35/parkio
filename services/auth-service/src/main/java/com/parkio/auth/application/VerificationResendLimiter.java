package com.parkio.auth.application;

/** Rate limiter for email-verification resend requests. */
public interface VerificationResendLimiter {

    boolean tryAcquire(String normalizedEmail);

    /** Gives the cooldown back when the request it was taken for delivered nothing. */
    void release(String normalizedEmail);
}
