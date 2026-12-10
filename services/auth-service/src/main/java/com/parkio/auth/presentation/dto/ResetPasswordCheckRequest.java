package com.parkio.auth.presentation.dto;

/**
 * C12: the reset link to check. Not validated here: a missing or blank token is answered like any unusable one
 * (400 INVALID_RESET_TOKEN), so the page has one answer to handle.
 */
public record ResetPasswordCheckRequest(String token) {
}
