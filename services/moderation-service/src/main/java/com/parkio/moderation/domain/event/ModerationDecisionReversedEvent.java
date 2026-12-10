package com.parkio.moderation.domain.event;

import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.ModerationCase;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

/**
 * Emitted once when an admin accepts an appeal: the decision of the case is reversed, and the
 * services that applied what it cost give that back (gamification refunds the points and trust the
 * decision took). {@code userId} is the appellant, the person the decision cost; {@code targetId}
 * is the spot for a spot case. The spot itself is not restored. A suspension is lifted through
 * {@code UserRestored}, which is emitted beside this event. The event id is derived from the appeal,
 * so the appeal can produce no second reversal.
 */
public record ModerationDecisionReversedEvent(
        UUID eventId,
        UUID appealId,
        UUID caseId,
        UUID userId,
        String targetType,
        UUID targetId,
        String resolutionAction,
        Instant occurredAt) implements ModerationEvent {

    public static final String TYPE = "ModerationDecisionReversed";
    public static final String AGGREGATE_TYPE = "ModerationCase";

    public static ModerationDecisionReversedEvent of(Appeal appeal, ModerationCase reversed, Instant occurredAt) {
        UUID eventId = UUID.nameUUIDFromBytes(
                ("parkio:moderation-decision-reversed:" + appeal.id()).getBytes(StandardCharsets.UTF_8));
        return new ModerationDecisionReversedEvent(eventId, appeal.id(), reversed.id(), appeal.appealUserId(),
                reversed.targetType().name(), reversed.targetId(), reversed.resolutionAction().name(), occurredAt);
    }

    @Override
    public String aggregateType() {
        return AGGREGATE_TYPE;
    }

    /** Keyed by the case, like every other event about the case's decision. */
    @Override
    public UUID aggregateId() {
        return caseId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
