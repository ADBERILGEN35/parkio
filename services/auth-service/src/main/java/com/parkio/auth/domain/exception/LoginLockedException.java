package com.parkio.auth.domain.exception;

import java.time.Duration;
import java.util.Objects;

/**
 * The login throttle refused a password check (per-client progressive delay or the account-wide delay for
 * unknown clients, CL-F15); counted by the {@code login_lockouts} metric. Answered as 429 {@code RATE_LIMITED}
 * with {@code Retry-After}, or, with {@code parkio.auth.login.throttle.distinct-response=false}, exactly like the
 * endpoint's wrong-password answer. Unknown addresses are counted and locked the same way, so neither answer
 * reveals whether an account exists.
 */
public class LoginLockedException extends AuthException {

    private final Duration retryAfter;

    public LoginLockedException() {
        this(AuthErrorCode.INVALID_CREDENTIALS, Duration.ZERO);
    }

    public LoginLockedException(Duration retryAfter) {
        this(AuthErrorCode.INVALID_CREDENTIALS, retryAfter);
    }

    /** For an endpoint whose wrong-password answer is not the login's. */
    public LoginLockedException(AuthErrorCode wrongPasswordCode, Duration retryAfter) {
        super(wrongPasswordCode);
        this.retryAfter = Objects.requireNonNull(retryAfter, "retryAfter");
    }

    /** How long the caller still has to wait; zero when unknown. */
    public Duration retryAfter() {
        return retryAfter;
    }
}
