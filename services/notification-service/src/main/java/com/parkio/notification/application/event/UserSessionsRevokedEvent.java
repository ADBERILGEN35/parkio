package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of auth-service's {@code UserSessionsRevoked} payload (C23, event-contracts.md), on
 * {@code parkio.auth.user} keyed by the user: sessions of the user ended (sign-out everywhere, a password change or
 * reset, an admin, a reused refresh token). {@code endedSessionId} is the refresh-token family of the one session
 * that ended; null means every session that existed at {@code occurredAt}. {@code reason} is for the record only:
 * this service acts on {@code endedSessionId}, so a reason it does not know changes nothing. Contracts are
 * duplicated, never shared (ai-context/01).
 */
public record UserSessionsRevokedEvent(
        UUID eventId,
        UUID userId,
        String reason,
        UUID endedSessionId,
        Instant occurredAt) {

    public static final String TYPE = "UserSessionsRevoked";
}
