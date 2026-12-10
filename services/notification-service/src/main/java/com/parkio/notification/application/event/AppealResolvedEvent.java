package com.parkio.notification.application.event;

import java.time.Instant;
import java.util.UUID;

/**
 * Local copy of moderation-service's {@code AppealResolved} payload (event-contracts.md).
 * Contracts are duplicated, never shared (ai-context/01). {@code userId} is the appellant. {@code accountRestored}
 * (additive, C3 amendment "Appeal outcome") says whether the appeal restored the account; older moderation-service
 * images do not send it (null).
 */
public record AppealResolvedEvent(
        UUID eventId,
        UUID appealId,
        UUID caseId,
        UUID userId,
        boolean accepted,
        Instant occurredAt,
        Boolean accountRestored) {

    public static final String TYPE = "AppealResolved";
}
