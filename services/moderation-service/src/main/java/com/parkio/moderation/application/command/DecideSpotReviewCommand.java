package com.parkio.moderation.application.command;

import com.parkio.moderation.domain.ModerationAction;
import java.util.UUID;

/**
 * A moderator's decision on a spot waiting in the review queue (#808): {@code APPROVE}
 * publishes the spot, {@code REJECT} rejects it. {@code note} is internal: it is kept with
 * the decision and never sent to the spot owner.
 */
public record DecideSpotReviewCommand(UUID spotId, UUID moderatorId, ModerationAction action, String note) {
}
