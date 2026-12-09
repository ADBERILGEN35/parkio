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
 */
public record UserRegisteredEvent(
        UUID eventId,
        UUID userId,
        String email,
        Instant occurredAt,
        String locale) {

    public static final String TYPE = "UserRegistered";
    public static final String AGGREGATE_TYPE = "AuthUser";

    public static UserRegisteredEvent of(UUID userId, String email, EmailLocale locale, Instant occurredAt) {
        return new UserRegisteredEvent(UUID.randomUUID(), userId, email, occurredAt, locale.code());
    }
}
