package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code ModerationDecisionReversed} payload (topic
 * {@code parkio.moderation.action}): an appeal against the decision of case {@code caseId} was
 * accepted. {@code userId} is the appellant, the person the decision cost; {@code targetId} is the
 * spot for a spot case. {@code caseReason} and {@code caseResolvedAt} (C16, additive) are the case's
 * reason code and the time of the reversed decision; an older producer omits them. Contracts are
 * duplicated, never shared (ai-context/01).
 */
public record ModerationDecisionReversedEvent(
        UUID eventId,
        UUID appealId,
        UUID caseId,
        UUID userId,
        String targetType,
        UUID targetId,
        String resolutionAction,
        Instant occurredAt,
        String caseReason,
        Instant caseResolvedAt) {

    public static final String TYPE = "ModerationDecisionReversed";

    public static final String TARGET_USER = "USER";
    public static final String TARGET_PARKING_SPOT = "PARKING_SPOT";

    /** The payload of a producer older than C16 (no case reason, no decision time). */
    public ModerationDecisionReversedEvent(UUID eventId, UUID appealId, UUID caseId, UUID userId, String targetType,
                                           UUID targetId, String resolutionAction, Instant occurredAt) {
        this(eventId, appealId, caseId, userId, targetType, targetId, resolutionAction, occurredAt, null, null);
    }
}
