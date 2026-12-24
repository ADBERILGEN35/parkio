package com.parkio.auth.application.event;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.UUID;

/**
 * Local DTO for {@code UserSuspended} on {@code parkio.moderation.action}: consumed from moderation-service,
 * and produced here for a suspension made in the admin panel ({@code origin = ADMIN_PANEL}, a fresh
 * {@code caseId} that moderation-service records as a decided case), and for re-emissions and the correction
 * of a refused restore (no case, no moderator, no origin). Contracts are duplicated per consumer — never a
 * shared module (ai-context/01, event-contracts.md). Intentionally a subset; unknown producer fields are
 * ignored by the configured ObjectMapper, and {@code origin} is absent from moderation-service's own events.
 * {@code caseReason} is the reason code of the moderation case, kept in the audit log; auth-service's own
 * events carry none.
 */
public record UserSuspendedEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        String origin,
        @JsonInclude(JsonInclude.Include.NON_NULL) String caseReason) {

    public static final String TYPE = "UserSuspended";
    /** A suspension made in the admin panel rather than decided on a moderation case. */
    public static final String ORIGIN_ADMIN_PANEL = "ADMIN_PANEL";

    /** An event that names no case reason: auth-service's own, and those sent before the field existed. */
    public UserSuspendedEvent(UUID eventId, UUID caseId, UUID userId, UUID moderatorId, Instant occurredAt,
                              String origin) {
        this(eventId, caseId, userId, moderatorId, occurredAt, origin, null);
    }
}
