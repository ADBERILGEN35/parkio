package com.parkio.user.domain.event;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.UUID;

/**
 * Domain event emitted when a user turns the notifications switch on or off (#666). Persisted to
 * the outbox in the same transaction as the preference change (ai-context/06). The relay publishes
 * it to {@code parkio.user.profile} keyed by the authUserId, so one user's changes stay in order.
 * notification-service keeps the latest value as its push gate. Carries only the id and the flag.
 */
public record NotificationsSwitchChangedEvent(
        UUID eventId,
        UUID authUserId,
        boolean notificationsEnabled,
        Instant occurredAt) {

    public static final String TYPE = "NotificationsSwitchChanged";
    /** The user's preferences; the aggregate id is the authUserId, which keys the record. */
    public static final String AGGREGATE_TYPE = "UserPreference";

    /**
     * {@code occurredAt} is kept to the microsecond, the precision both services' databases store, so the
     * payload, the outbox row and notification-service's "latest change wins" compare the same instant.
     */
    public static NotificationsSwitchChangedEvent of(UUID authUserId, boolean notificationsEnabled, Instant occurredAt) {
        return new NotificationsSwitchChangedEvent(UUID.randomUUID(), authUserId, notificationsEnabled,
                occurredAt.truncatedTo(ChronoUnit.MICROS));
    }
}
