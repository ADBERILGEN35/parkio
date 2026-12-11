package com.parkio.moderation.domain.event;

import com.parkio.moderation.domain.Appeal;
import java.time.Instant;
import java.util.UUID;

/**
 * Emitted when an admin resolves an appeal (accepted or rejected). {@code accountRestored} (additive, C3 amendment
 * "Appeal outcome") is {@code true} exactly when the same transaction sends {@code UserRestored} with this case id:
 * the accepted appeal of the suspension in force (D-A5). It is {@code false} for an accepted appeal that lifts
 * nothing and for a rejected one, so notification-service tells the outcome this service decided.
 */
public record AppealResolvedEvent(
        UUID eventId,
        UUID appealId,
        UUID caseId,
        UUID userId,
        boolean accepted,
        Instant occurredAt,
        boolean accountRestored) implements ModerationEvent {

    public static final String TYPE = "AppealResolved";
    public static final String AGGREGATE_TYPE = "Appeal";

    public static AppealResolvedEvent of(Appeal appeal, boolean accountRestored, Instant occurredAt) {
        return of(appeal, appeal.appealUserId(), accountRestored, occurredAt);
    }

    /**
     * As {@link #of(Appeal, boolean, Instant)}, naming {@code userId}: the sentinel for an erased appellant (D-P7).
     */
    public static AppealResolvedEvent of(Appeal appeal, UUID userId, boolean accountRestored, Instant occurredAt) {
        return new AppealResolvedEvent(UUID.randomUUID(), appeal.id(), appeal.caseId(),
                userId, appeal.isAccepted(), occurredAt, accountRestored);
    }

    @Override
    public String aggregateType() {
        return AGGREGATE_TYPE;
    }

    @Override
    public UUID aggregateId() {
        return appealId;
    }

    @Override
    public String eventType() {
        return TYPE;
    }
}
