package com.parkio.moderation.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One administrator's step from a spot to a case about the account that shared it (PG-18). Append-only: the audit of
 * the step, and the way back from the account's case to the spot. Pure domain.
 *
 * @param caseId       the case about the account
 * @param originCaseId the case about the spot, or about its photo, that the step was taken from; null for a spot in the
 *                     review queue that had no case
 * @param reason       why the administrator took the step, also where the account's open case has another reason
 * @param openedCase   false when the account already had an open case, which the step only linked
 */
public record SharerCaseLink(
        UUID id,
        UUID caseId,
        UUID originCaseId,
        UUID parkingSpotId,
        ModerationReason reason,
        UUID openedBy,
        boolean openedCase,
        Instant createdAt) {

    public SharerCaseLink {
        Objects.requireNonNull(id, "id");
        Objects.requireNonNull(caseId, "caseId");
        Objects.requireNonNull(parkingSpotId, "parkingSpotId");
        Objects.requireNonNull(reason, "reason");
        Objects.requireNonNull(openedBy, "openedBy");
        Objects.requireNonNull(createdAt, "createdAt");
    }
}
