package com.parkio.auth.application.event;

import com.fasterxml.jackson.annotation.JsonInclude;
import java.time.Instant;
import java.util.UUID;

/**
 * Local DTO for moderation-service's {@code UserRestored} event (consumed from
 * {@code parkio.moderation.action}). Contracts are duplicated per consumer — never a
 * shared module (ai-context/01, event-contracts.md). {@code caseReason} is the reason code of the moderation
 * case, kept in the audit log; auth-service's own events, the admin panel's restores and the correction of a
 * refused suspension, carry none.
 */
public record UserRestoredEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        @JsonInclude(JsonInclude.Include.NON_NULL) String caseReason) {

    public static final String TYPE = "UserRestored";
    /** The case id of a restore that names no decision and lifts whatever suspension is in place (D-A5). */
    public static final UUID NO_CASE = new UUID(0L, 0L);

    /** An event that names no case reason: auth-service's own, and those sent before the field existed. */
    public UserRestoredEvent(UUID eventId, UUID caseId, UUID userId, UUID moderatorId, Instant occurredAt) {
        this(eventId, caseId, userId, moderatorId, occurredAt, null);
    }
}
