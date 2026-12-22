package com.parkio.notification.application;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * A position in a user's notifications, newest first: a notification's creation time and, as several can share one
 * instant, its id. The next page starts right after it, whether or not that notification still exists.
 */
public record NotificationCursor(Instant createdAt, UUID id) {

    public NotificationCursor {
        Objects.requireNonNull(createdAt, "createdAt");
        Objects.requireNonNull(id, "id");
    }
}
