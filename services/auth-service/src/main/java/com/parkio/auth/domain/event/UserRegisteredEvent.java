package com.parkio.auth.domain.event;

import com.parkio.auth.domain.EmailLocale;
import java.time.Instant;
import java.util.UUID;

/**
 * Domain event emitted when a new account is registered. Persisted to the
 * outbox in the same transaction as the registration (ai-context/06). Carries
 * only IDs and minimal data — no other service's model.
 *
 * <p>{@code locale} is the language chosen at registration ({@code tr} or {@code en}), so a consumer can
 * start the user's profile in it. It was appended later: events written before it do not carry it.
 *
 * <p>{@code displayName} (D-D5) is the name given at registration, or null; appended later as well. When the
 * account is erased, the stored event's address and name are replaced (AUTHINF-11).
 */
public record UserRegisteredEvent(
        UUID eventId,
        UUID userId,
        String email,
        Instant occurredAt,
        String locale,
        String displayName) {

    public static final String TYPE = "UserRegistered";
    public static final String AGGREGATE_TYPE = "AuthUser";

    public UserRegisteredEvent(UUID eventId, UUID userId, String email, Instant occurredAt, String locale) {
        this(eventId, userId, email, occurredAt, locale, null);
    }

    public static UserRegisteredEvent of(UUID userId, String email, EmailLocale locale, Instant occurredAt) {
        return of(userId, email, locale, occurredAt, null);
    }

    public static UserRegisteredEvent of(UUID userId, String email, EmailLocale locale, Instant occurredAt,
                                         String displayName) {
        return new UserRegisteredEvent(UUID.randomUUID(), userId, email, occurredAt, locale.code(), displayName);
    }
}
