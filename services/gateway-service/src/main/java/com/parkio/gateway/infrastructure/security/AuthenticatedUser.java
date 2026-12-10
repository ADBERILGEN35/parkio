package com.parkio.gateway.infrastructure.security;

import java.util.List;

/**
 * Verified identity extracted from a valid access token. Mirrors the auth-service
 * JWT claims ({@code sub}, {@code email}, {@code roles}, {@code status},
 * {@code session_epoch}, {@code sid}) and is the source for the trusted {@code X-User-*}
 * and {@code X-Parkio-Session-Id} headers injected downstream.
 *
 * <p>{@code sessionId} is {@code null} when the token names no session (issued before the
 * claim existed, or an appeal session).
 *
 * <p>{@code sessionEpoch} is {@code null} when the claim is absent (a legacy token
 * issued before epochs existed); the edge revocation check treats that as epoch 0.
 *
 * <p>{@code appealSession} marks the restricted token of a suspended account (the configured
 * appeal audience with {@code scope=appeal}). It carries no roles and reaches only the appeal
 * routes ({@link AppealSessionRoutes}).
 */
public record AuthenticatedUser(String userId, String email, List<String> roles, String status,
                                Long sessionEpoch, boolean appealSession, String sessionId) {

    /** An ordinary access token (the API audience) that names no session. */
    public AuthenticatedUser(String userId, String email, List<String> roles, String status, Long sessionEpoch) {
        this(userId, email, roles, status, sessionEpoch, false, null);
    }

    public AuthenticatedUser(String userId, String email, List<String> roles, String status, Long sessionEpoch,
                             boolean appealSession) {
        this(userId, email, roles, status, sessionEpoch, appealSession, null);
    }
}
