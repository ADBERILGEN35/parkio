package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.SharerCaseLink;
import java.time.Instant;
import java.util.UUID;
import java.util.function.UnaryOperator;

/** What ties a case about an account to the spot that led to it (administrators only, PG-18). */
public record SharerCaseLinkResponse(
        /** The case about the account that shared the spot. */
        UUID caseId,
        /** The case about the spot or its photo it was opened from; null for a spot in review that had no case. */
        UUID originCaseId,
        UUID parkingSpotId,
        /** Why the administrator took the step; the case itself may have been opened for another reason. */
        ModerationReason reason,
        /** The administrator; the erased-account sentinel once their account was erased. */
        UUID openedBy,
        Instant openedAt) {

    /** {@code staffShown} gives how a staff id is shown: the sentinel for an erased account. */
    public static SharerCaseLinkResponse from(SharerCaseLink link, UnaryOperator<UUID> staffShown) {
        return new SharerCaseLinkResponse(link.caseId(), link.originCaseId(), link.parkingSpotId(), link.reason(),
                staffShown.apply(link.openedBy()), link.createdAt());
    }
}
