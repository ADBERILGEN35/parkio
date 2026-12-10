package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.CaseAboutUser;
import com.parkio.moderation.domain.AppealStatus;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationReason;
import com.parkio.moderation.domain.ModerationTargetType;
import java.time.Instant;
import java.util.UUID;

/**
 * A decision about the caller, as they may see it: what was decided and why, and whether
 * they can still appeal it. The moderator's identity and resolution note stay internal.
 * {@code appealStatus} is {@code null} until the caller appeals. Additive fields:
 * {@code targetType} ({@code USER} for a decision about the account, {@code PARKING_SPOT} for the
 * rejection of the caller's spot), {@code spotId} (null for an account decision) and
 * {@code appealDeadline} (null when the decision cannot be appealed).
 */
public record CaseAboutMeResponse(
        UUID id,
        ModerationReason reason,
        ModerationAction resolutionAction,
        Instant resolvedAt,
        boolean appealable,
        AppealStatus appealStatus,
        ModerationTargetType targetType,
        UUID spotId,
        Instant appealDeadline) {

    public static CaseAboutMeResponse from(CaseAboutUser c) {
        boolean aboutSpot = c.moderationCase().targetType() == ModerationTargetType.PARKING_SPOT;
        return new CaseAboutMeResponse(c.moderationCase().id(), c.moderationCase().reason(),
                c.moderationCase().resolutionAction(), c.moderationCase().resolvedAt(), c.appealable(),
                c.appeal() == null ? null : c.appeal().status(), c.moderationCase().targetType(),
                aboutSpot ? c.moderationCase().targetId() : null, c.appealDeadline());
    }
}
