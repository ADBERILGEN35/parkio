package com.parkio.auth.domain.event;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * Sessions of an account ended, so a consumer can drop what it keeps per session (C23). A session is a
 * refresh-token family; its access tokens name it in the {@code sid} claim and the gateway passes it on as
 * {@code X-Parkio-Session-Id}. {@code endedSessionId} is the one session that ended; null means every session
 * the account had at {@code occurredAt} ended. Written to the outbox in the transaction that ends the sessions,
 * also when none was active, and only for the {@link Reason}s below (a single sign-out, a suspension or an
 * erasure write none). Published to {@code parkio.auth.user}, keyed by {@code userId}.
 */
public record UserSessionsRevokedEvent(
        UUID eventId,
        UUID userId,
        Reason reason,
        UUID endedSessionId,
        Instant occurredAt) {

    public static final String TYPE = "UserSessionsRevoked";
    public static final String AGGREGATE_TYPE = "AuthUser";

    public enum Reason {
        SIGN_OUT_EVERYWHERE,
        PASSWORD_CHANGED,
        PASSWORD_RESET,
        ADMIN_ENDED_ALL,
        ADMIN_ENDED_ONE,
        REFRESH_TOKEN_REUSE
    }

    /** Every session the account had at {@code occurredAt} ended. */
    public static UserSessionsRevokedEvent everySession(UUID userId, Reason reason, Instant occurredAt) {
        return new UserSessionsRevokedEvent(UUID.randomUUID(), userId, reason, null, occurredAt);
    }

    /** The one session {@code sessionId} (a refresh-token family) ended. */
    public static UserSessionsRevokedEvent oneSession(UUID userId, Reason reason, UUID sessionId, Instant occurredAt) {
        return new UserSessionsRevokedEvent(
                UUID.randomUUID(), userId, reason, Objects.requireNonNull(sessionId, "sessionId"), occurredAt);
    }
}
