package com.parkio.moderation.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of a {@code UserSuspended} read back from {@code parkio.moderation.action}. Two services
 * produce it there: moderation-service itself, for a case it decided, and auth-service, for a
 * suspension made in the admin panel, which carries {@code origin = "ADMIN_PANEL"} and a fresh
 * {@code caseId}. Only the latter is recorded here, as a decided case.
 */
public record AccountSuspendedEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        String origin) {

    public static final String TYPE = "UserSuspended";
    public static final String ORIGIN_ADMIN_PANEL = "ADMIN_PANEL";

    public boolean fromAdminPanel() {
        return ORIGIN_ADMIN_PANEL.equals(origin);
    }
}
