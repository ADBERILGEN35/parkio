package com.parkio.moderation.domain.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when a suspended user is restored: by a moderator's {@code RESTORE_USER} decision, with {@link #NO_CASE}
 * as the case id, or by the accepted appeal of the suspension in force, with that case's id (D-A5).
 * {@code caseReason} is the reason code of the case the decision came from (no free text), so a consumer can
 * record why; null in an event recorded before it was added.
 */
public record UserRestoredEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        String caseReason) implements ModerationEvent {

    public static final String TYPE = "UserRestored";
    public static final String AGGREGATE_TYPE = "User";

    /**
     * The case id of a restore that names no decision: a moderator's {@code RESTORE_USER} restores the account
     * explicitly and lifts the suspension in force whatever decision set it, as an admin-panel restore does (D-A5).
     */
    public static final UUID NO_CASE = new UUID(0L, 0L);

    public static UserRestoredEvent of(UUID caseId, UUID userId, UUID moderatorId, Instant occurredAt,
                                       String caseReason) {
        return new UserRestoredEvent(UUID.randomUUID(), caseId, userId, moderatorId, occurredAt, caseReason);
    }

    @Override
    public String aggregateType() {
        return AGGREGATE_TYPE;
    }

    @Override
    public UUID aggregateId() {
        return userId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
