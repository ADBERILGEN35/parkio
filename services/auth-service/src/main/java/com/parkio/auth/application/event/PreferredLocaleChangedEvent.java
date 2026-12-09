package com.parkio.auth.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local DTO for user-service's {@code PreferredLocaleChanged} event (consumed from
 * {@code parkio.user.profile}; contract in docs/architecture/event-contracts.md, fixture
 * {@code PreferredLocaleChanged.json}). The language is kept as sent: a value auth-service does not support
 * is ignored, never mapped to a default.
 */
public record PreferredLocaleChangedEvent(
        UUID eventId,
        UUID authUserId,
        String preferredLocale,
        Instant occurredAt) {

    public static final String TYPE = "PreferredLocaleChanged";
}
