package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of user-service's {@code NotificationsSwitchChanged} payload (event-contracts.md): the
 * user turned the notifications switch on or off (#666). Contracts are duplicated, never shared
 * (ai-context/01). {@code notificationsEnabled} is a {@link Boolean} so that a payload without it
 * fails instead of reading as "off".
 */
public record NotificationsSwitchChangedEvent(
        UUID eventId,
        UUID authUserId,
        Boolean notificationsEnabled,
        Instant occurredAt) {

    public static final String TYPE = "NotificationsSwitchChanged";
}
