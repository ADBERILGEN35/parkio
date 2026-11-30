package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.application.CaseAboutUser;
import com.parkio.moderation.domain.AppealStatus;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationReason;
import java.time.Instant;
import java.util.UUID;

/**
 * A decision about the caller, as they may see it: what was decided and why, and whether
 * they can still appeal it. The moderator's identity and resolution note stay internal.
 * {@code appealStatus} is {@code null} until the caller appeals.
 */
public record CaseAboutMeResponse(
        UUID id,
        ModerationReason reason,
        ModerationAction resolutionAction,
        Instant resolvedAt,
        boolean appealable,
        AppealStatus appealStatus) {

    public static CaseAboutMeResponse from(CaseAboutUser c) {
        return new CaseAboutMeResponse(c.moderationCase().id(), c.moderationCase().reason(),
                c.moderationCase().resolutionAction(), c.moderationCase().resolvedAt(), c.appealable(),
                c.appeal() == null ? null : c.appeal().status());
    }
}
