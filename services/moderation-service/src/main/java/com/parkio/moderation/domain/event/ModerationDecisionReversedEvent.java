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
 * is the spot for a spot case; {@code caseReason} and {@code caseResolvedAt} say which decision it
 * was, so a consumer can give back a cost it has no record of. The spot itself is not restored. A suspension is lifted through
 * {@code UserRestored}, which is emitted beside this event when the case is the suspension in force (D-A5). The
 * event id is derived from the appeal, so the appeal can produce no second reversal.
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
        Instant caseResolvedAt) implements ModerationEvent {

    public static final String TYPE = "ModerationDecisionReversed";
    public static final String AGGREGATE_TYPE = "ModerationCase";

    public static ModerationDecisionReversedEvent of(Appeal appeal, ModerationCase reversed, Instant occurredAt) {
        return of(appeal, reversed, appeal.appealUserId(), reversed.targetId(), occurredAt);
    }

    /**
     * As {@link #of(Appeal, ModerationCase, Instant)}, naming {@code userId} and {@code targetId}: the sentinel for
     * an erased user.
     */
    public static ModerationDecisionReversedEvent of(Appeal appeal, ModerationCase reversed, UUID userId,
                                                     UUID targetId, Instant occurredAt) {
        UUID eventId = UUID.nameUUIDFromBytes(
                ("parkio:moderation-decision-reversed:" + appeal.id()).getBytes(StandardCharsets.UTF_8));
        return new ModerationDecisionReversedEvent(eventId, appeal.id(), reversed.id(), userId,
                reversed.targetType().name(), targetId, reversed.resolutionAction().name(), occurredAt,
                reversed.reason().name(), reversed.resolvedAt());
    }

    @Override
    public String aggregateType() {
        return AGGREGATE_TYPE;
    }

    /**
     * The Kafka key: the case, as for the case's lifecycle events, so the reversal shares their
     * partition.
     */
    @Override
    public UUID aggregateId() {
        return caseId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
