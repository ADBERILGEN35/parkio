package com.parkio.auth.domain.exception;

/**
 * Stable, domain-level error codes. They are framework-free (no HTTP here);
 * the presentation layer maps them to HTTP status codes and consistent API
 * error bodies (ai-context/04).
 */
public enum AuthErrorCode {
    EMAIL_ALREADY_EXISTS("Email is already registered."),
    INVALID_CREDENTIALS("Invalid email or password."),
    CURRENT_PASSWORD_INCORRECT("Current password is incorrect."),
    INVALID_REFRESH_TOKEN("Refresh token is invalid or expired."),
    INVALID_VERIFICATION_TOKEN("Email verification token is invalid or expired."),
    INVALID_RESET_TOKEN("Password reset token is invalid or expired."),
    ACCOUNT_NOT_VERIFIED("Please verify your email before signing in."),
    WEAK_PASSWORD("Password does not meet the security requirements."),
    PASSWORD_TOO_LONG("Password must be at most 72 bytes when UTF-8 encoded."),
    PASSWORD_UNCHANGED("New password must be different from the current password."),
    USER_NOT_ACTIVE("Account is not active."),
    /** An appeal session was asked for an account that is not suspended: it signs in instead (C1). */
    ACCOUNT_NOT_SUSPENDED("Account is not suspended."),
    USER_NOT_FOUND("User not found."),
    FORBIDDEN("You are not allowed to perform this action."),
    CONFLICT("The request conflicts with the current state."),
    LAST_SUPER_ADMIN("Cannot remove or demote the final SUPER_ADMIN."),
    PRIVILEGE_ESCALATION("This role change is not permitted."),
    INVALID_ADMIN_ACTION("The administrative action is invalid."),
    SESSION_NOT_FOUND("Session not found."),
    RATE_LIMITED("Too many requests. Try again later."),
    BOOTSTRAP_DISABLED("Admin bootstrap is disabled."),
    ACCOUNT_ERASURE_DISABLED("Account deletion is not available."),
    ACCOUNT_ERASURE_IN_PROGRESS("Account deletion is already in progress."),
    DURABLE_RECORDING_UNAVAILABLE("Durable erasure recording is unavailable."),
    EMAIL_DELIVERY_UNAVAILABLE("Email delivery is temporarily unavailable. Please try again later."),
    REGISTRATION_CLOSED("Registration is currently closed."),
    REGISTRATION_INVITE_REQUIRED("A valid registration invite is required."),
    REGISTRATION_INVITE_INVALID("Registration invite is invalid or expired.");

    private final String defaultMessage;

    AuthErrorCode(String defaultMessage) {
        this.defaultMessage = defaultMessage;
    }

    public String defaultMessage() {
        return defaultMessage;
    }
}
