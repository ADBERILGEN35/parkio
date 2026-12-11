package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code ModerationCaseResolved} payload
 * (event-contracts.md). Contracts are duplicated, never shared (ai-context/01). The
 * notified user is {@code targetId} only when {@code targetType == "USER"}; otherwise the
 * case targets a spot/media and there is no user to notify. {@code appealable} (additive,
 * #667) is moderation-service's verdict on whether that user can appeal the decision; it is
 * {@code null} in events produced before the field existed.
 */
public record ModerationCaseResolvedEvent(
        UUID eventId,
        UUID caseId,
        String targetType,
        UUID targetId,
        String action,
        UUID moderatorId,
        Instant occurredAt,
        Boolean appealable) {

    public static final String TYPE = "ModerationCaseResolved";
    public static final String TARGET_TYPE_USER = "USER";

    /** The case is dismissed: no violation. */
    public static final String ACTION_APPROVE = "APPROVE";

    /** A moderator restores the account (D-A5: whatever decision suspended it). */
    public static final String ACTION_RESTORE_USER = "RESTORE_USER";
}
