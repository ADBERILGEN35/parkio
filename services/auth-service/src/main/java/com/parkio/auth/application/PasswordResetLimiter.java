package com.parkio.auth.application;

/** Rate limiter for password reset requests. */
public interface PasswordResetLimiter {

    boolean tryAcquire(String normalizedEmail);

    /** Gives the cooldown back when the request it was taken for delivered nothing. */
    void release(String normalizedEmail);
}
