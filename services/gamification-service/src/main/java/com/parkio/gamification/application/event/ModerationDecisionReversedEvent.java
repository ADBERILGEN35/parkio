package com.parkio.gamification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code ModerationDecisionReversed} payload (topic
 * {@code parkio.moderation.action}): an appeal against the decision of case {@code caseId} was
 * accepted. {@code userId} is the appellant, the person the decision cost; {@code targetId} is the
 * spot for a spot case. Contracts are duplicated, never shared (ai-context/01).
 */
public record ModerationDecisionReversedEvent(
        UUID eventId,
        UUID appealId,
        UUID caseId,
        UUID userId,
        String targetType,
        UUID targetId,
        String resolutionAction,
        Instant occurredAt) {

    public static final String TYPE = "ModerationDecisionReversed";

    public static final String TARGET_USER = "USER";
    public static final String TARGET_PARKING_SPOT = "PARKING_SPOT";
}
