package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of the {@code UserRestored} payload (event-contracts.md): moderation-service's, with the case whose
 * decision or accepted appeal restored the account, and auth-service's from the admin panel, which sends the
 * all-zero case id, or {@code origin = ADMIN_PANEL} (additive) once it records a case for it. Contracts are
 * duplicated, never shared (ai-context/01).
 */
public record UserRestoredEvent(
        UUID eventId,
        UUID caseId,
        UUID userId,
        UUID moderatorId,
        Instant occurredAt,
        String origin) {

    public static final String TYPE = "UserRestored";

    /**
     * Whether this event is the user's only news of the restoration. moderation-service's own restoration belongs
     * to a decision ({@code ModerationCaseResolved}) or an accepted appeal, which tell the user; the admin panel's
     * has no such event.
     */
    public boolean announcesItself() {
        return UserSuspendedEvent.ORIGIN_ADMIN_PANEL.equals(origin) || caseId == null
                || UserSuspendedEvent.NO_CASE.equals(caseId);
    }
}
