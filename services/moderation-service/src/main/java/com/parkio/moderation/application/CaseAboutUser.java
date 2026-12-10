package com.parkio.moderation.application;

import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.ModerationCase;
import java.time.Instant;

/**
 * A decision about a user: a RESOLVED case about their account, or the rejection of a spot whose
 * recorded owner they are, with their appeal against it ({@code null} when they have not
 * appealed). {@code appealable}: the decision costs them, it is within the appeal window
 * ({@link ModerationCase#isAppealableBy}) and they have not appealed yet, because
 * {@link ModerationApplicationService#createAppeal} accepts one appeal per case.
 * {@code appealDeadline} is null when nobody can appeal the decision.
 */
public record CaseAboutUser(ModerationCase moderationCase, Appeal appeal, boolean appealable,
                            Instant appealDeadline) {
}
