package com.parkio.user.domain.event;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

/**
 * Emitted when a user changes the app language stored on their preferences, so the account language
 * outside user-service (auth-service's e-mails) can follow it. Written to the outbox in the same
 * transaction as the change and published to {@code parkio.user.profile} keyed by the authUserId, so one
 * user's changes stay in order; the latest {@code occurredAt} wins. Carries only the id and the code.
 */
public record PreferredLocaleChangedEvent(
        UUID eventId,
        UUID authUserId,
        String preferredLocale,
        Instant occurredAt) {

    public static final String TYPE = "PreferredLocaleChanged";
    /** Same aggregate as {@link NotificationsSwitchChangedEvent}: the user's preferences. */
    public static final String AGGREGATE_TYPE = NotificationsSwitchChangedEvent.AGGREGATE_TYPE;

    /** Microseconds, the precision both sides store, so payload and outbox row carry the same instant. */
    public static PreferredLocaleChangedEvent of(UUID authUserId, String preferredLocale, Instant occurredAt) {
        return new PreferredLocaleChangedEvent(UUID.randomUUID(), authUserId, preferredLocale,
                occurredAt.truncatedTo(ChronoUnit.MICROS));
    }
}
