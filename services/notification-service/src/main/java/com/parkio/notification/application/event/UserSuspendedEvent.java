package com.parkio.notification.application.event;

import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the {@code UserSuspended} payload (event-contracts.md): moderation-service's, with the case whose
 * decision suspended the account, and auth-service's from the admin panel. {@code origin} (additive, C3) is
 * {@code ADMIN_PANEL} on auth-service's, which then carries the id of the case moderation-service records for it;
 * older auth-service images send the all-zero case id and no origin. Contracts are duplicated, never shared
 * (ai-context/01).
 */
public record UserSuspendedEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        String origin) {

    public static final String TYPE = "UserSuspended";

    public static final String ORIGIN_ADMIN_PANEL = "ADMIN_PANEL";

    /** The case id of a suspension no moderation case stands behind (auth-service's admin panel before C3). */
    public static final UUID NO_CASE = new UUID(0L, 0L);

    /**
     * The fixed id of auth-service's one-off re-emission of a suspension that already happened (ADMIN-PANEL.md,
     * "Re-sending suspensions"): the producer's own derivation, so the user is not told again about an old
     * suspension.
     */
    public static UUID reemissionEventId(UUID userId, Instant occurredAt) {
        return UUID.nameUUIDFromBytes(("parkio-auth:UserSuspended:reemission:" + userId + ":" + occurredAt)
                .getBytes(StandardCharsets.UTF_8));
    }

    /** The case the suspension belongs to, when a case stands behind it. */
    public UUID announcedCaseId() {
        return caseId == null || NO_CASE.equals(caseId) ? null : caseId;
    }

    /**
     * Whether this event is the user's only news of the suspension. A moderator's decision is told by its
     * {@code ModerationCaseResolved}, so the suspension it causes adds no second notice; the admin panel's has no
     * such event, and a re-emission is no news.
     */
    public boolean announcesItself() {
        if (userId == null || reemissionEventId(userId, occurredAt).equals(eventId)) {
            return false;
        }
        return ORIGIN_ADMIN_PANEL.equals(origin) || announcedCaseId() == null;
    }
}
