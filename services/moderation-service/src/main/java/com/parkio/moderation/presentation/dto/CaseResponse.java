package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.port.SpotEndingRepository.SpotEnding;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationSeverity;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
import java.util.UUID;

/** Response view of a moderation case (moderator/admin only). */
public record CaseResponse(
        UUID id,
        ModerationTargetType targetType,
        UUID targetId,
        ModerationReason reason,
        ModerationSeverity severity,
        ModerationStatus status,
        UUID assignedModeratorId,
        int reportCount,
        ModerationAction resolutionAction,
        String resolutionNote,
        Instant openedAt,
        Instant updatedAt,
        Instant resolvedAt,
        /**
         * Set only for an {@code EXPIRED} case (#814): parking-service's reason for ending the spot's
         * review before a decision, e.g. {@code STALE_BEFORE_PUBLICATION}.
         */
        String expiryReason,
        /**
         * For a case about a spot that ended in parking-service while it was published: when
         * it ended. The case stays open and decidable. Null otherwise.
         */
        Instant spotEndedAt,
        /** How that spot ended: {@code EXPIRED}, {@code FILLED}, {@code CLAIMED}, or parking-service's expiry reason. */
        String spotEndReason,
        /**
         * The staff member who decided the case, from the decision record; null while nobody decided it. The
         * erased-account sentinel when that staff account was erased.
         */
        UUID resolvedBy,
        /**
         * True for a spot case whose approval came too late to publish the spot: parking-service ended the
         * spot's review because its publishable deadline passed first ({@code STALE_BEFORE_PUBLICATION}).
         */
        boolean approvalTooLate) {

    public static CaseResponse from(ModerationCase c) {
        return from(c, null, null, false);
    }

    public static CaseResponse from(ModerationCase c, SpotEnding spotEnding, UUID resolvedBy,
                                    boolean approvalTooLate) {
        return new CaseResponse(c.id(), c.targetType(), c.targetId(), c.reason(), c.severity(), c.status(),
                c.assignedModeratorId(), c.reportCount(), c.resolutionAction(), c.resolutionNote(),
                c.openedAt(), c.updatedAt(), c.resolvedAt(), c.expiryReason(),
                spotEnding == null ? null : spotEnding.endedAt(), spotEnding == null ? null : spotEnding.reason(),
                resolvedBy, approvalTooLate);
    }
}
