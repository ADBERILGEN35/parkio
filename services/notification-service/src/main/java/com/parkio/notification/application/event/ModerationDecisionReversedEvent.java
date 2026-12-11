package com.parkio.notification.application.event;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code ModerationDecisionReversed} payload (event-contracts.md): an admin
 * accepted the appeal {@code appealId}, so the decision of case {@code caseId} is reversed and gamification-service
 * gives back what it cost {@code userId}, naming this event as the refund's related event. Its id is derived from
 * the appeal ({@link #eventIdFor}), so the appeal's own {@code AppealResolved} can find the same notice. Contracts
 * are duplicated, never shared (ai-context/01).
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

    public static final String ACTION_SUSPEND_USER = "SUSPEND_USER";

    /** moderation-service's derivation of this event's id from the accepted appeal. */
    public static UUID eventIdFor(UUID appealId) {
        return UUID.nameUUIDFromBytes(("parkio:moderation-decision-reversed:" + appealId)
                .getBytes(StandardCharsets.UTF_8));
    }
}
