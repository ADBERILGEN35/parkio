package com.parkio.auth.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local DTO for {@code UserSuspended} on {@code parkio.moderation.action}: consumed from moderation-service,
 * and produced here for a suspension made in the admin panel ({@code origin = ADMIN_PANEL}, a fresh
 * {@code caseId} that moderation-service records as a decided case) and for re-emissions (no case, no
 * moderator, no origin). Contracts are duplicated per consumer — never a shared module (ai-context/01,
 * event-contracts.md). Intentionally a subset; unknown producer fields are ignored by the configured
 * ObjectMapper, and {@code origin} is absent from moderation-service's own events.
 */
public record UserSuspendedEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        String origin) {

    public static final String TYPE = "UserSuspended";
    /** A suspension made in the admin panel rather than decided on a moderation case. */
    public static final String ORIGIN_ADMIN_PANEL = "ADMIN_PANEL";
}
