package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.AccountErasureHandler;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
import java.util.UUID;
import java.util.function.UnaryOperator;

/**
 * Response view of an appeal. For staff, the appealed decision comes with it (additive, null when
 * not known): what the case was about, why, what was decided and when, so an admin decides the
 * appeal with the decision in view and knows what accepting gives back. The note of an appellant who was
 * erased is never shown (owner decision D-P7): erasure deletes it, and a note that an erasure before that rule
 * left stored under the sentinel stays hidden. A resolver whose staff account was erased is shown as the sentinel,
 * also where an erasure before that rule left the id stored.
 */
public record AppealResponse(
        UUID id,
        UUID appealUserId,
        UUID caseId,
        String note,
        AppealStatus status,
        UUID resolverModeratorId,
        String resolutionNote,
        Instant createdAt,
        Instant resolvedAt,
        ModerationTargetType caseTargetType,
        UUID caseTargetId,
        ModerationReason caseReason,
        ModerationAction caseResolutionAction,
        Instant caseResolvedAt) {

    public static AppealResponse from(Appeal a) {
        return from(a, null, UnaryOperator.identity());
    }

    /** {@code staffShown} gives how the resolver's staff id is shown: the sentinel for an erased account. */
    public static AppealResponse from(Appeal a, ModerationCase appealed, UnaryOperator<UUID> staffShown) {
        String note = AccountErasureHandler.ERASED_USER_SENTINEL.equals(a.appealUserId()) ? null : a.note();
        return new AppealResponse(a.id(), a.appealUserId(), a.caseId(), note, a.status(),
                staffShown.apply(a.resolverModeratorId()), a.resolutionNote(), a.createdAt(), a.resolvedAt(),
                appealed == null ? null : appealed.targetType(), appealed == null ? null : appealed.targetId(),
                appealed == null ? null : appealed.reason(), appealed == null ? null : appealed.resolutionAction(),
                appealed == null ? null : appealed.resolvedAt());
    }
}
