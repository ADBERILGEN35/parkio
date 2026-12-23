package com.parkio.auth.application;

/**
 * Per-address cooldown shared by every mail a registration can send (the verification link of a new or taken-over
 * account, a fresh link, the "you already have an account" notice). Taken on every registration path, so a
 * repeated registration of one address within the cooldown sends nothing whichever path it takes.
 */
public interface RegistrationMailLimiter {

    boolean tryAcquire(String normalizedEmail);

    /** Gives the cooldown back: the mail provider refused the mail it was taken for, so nothing went out. */
    void release(String normalizedEmail);
}
