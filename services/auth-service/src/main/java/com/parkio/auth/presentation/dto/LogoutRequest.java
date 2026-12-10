package com.parkio.auth.presentation.dto;

import java.util.UUID;

/**
 * Optional request body of {@code POST /api/v1/auth/logout}. Native clients send the refresh token here (web
 * clients present the cookie and send no token). {@code expectedUserId} (optional on both transports, C27) is the
 * account the client means to sign out: a live session of another account is then left alone and the answer is
 * {@code 200 {"revoked": false}} instead of {@code 204}.
 */
public record LogoutRequest(String refreshToken, UUID expectedUserId) {
}
