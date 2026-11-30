package com.parkio.moderation.application;

import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.ModerationCase;

/**
 * A decision about a user: a RESOLVED case that targeted their account, with their appeal
 * against it ({@code null} when they have not appealed). It can be appealed when the decision
 * is one against them ({@link ModerationCase#isAppealableBy}) and they have not appealed yet,
 * because {@link ModerationApplicationService#createAppeal} accepts one appeal per case.
 */
public record CaseAboutUser(ModerationCase moderationCase, Appeal appeal) {

    public boolean appealable() {
        return appeal == null && moderationCase.isAppealableBy(moderationCase.targetId());
    }
}
