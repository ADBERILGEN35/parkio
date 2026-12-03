package com.parkio.moderation.presentation.dto;

import com.parkio.moderation.domain.ModerationAction;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * A moderator's decision on a spot waiting in the review queue (#808). {@code note} is an
 * internal note kept with the decision; it is not sent to the spot owner. Its limit matches
 * the {@code resolution_note} and decision {@code note} columns.
 */
public record SpotReviewDecisionRequest(
        @NotNull Decision decision,
        @Size(max = 1000) String note) {

    /** The two outcomes of a spot review: publish the spot, or reject it. */
    public enum Decision {
        APPROVE(ModerationAction.APPROVE),
        REJECT(ModerationAction.REJECT);

        private final ModerationAction action;

        Decision(ModerationAction action) {
            this.action = action;
        }

        public ModerationAction action() {
            return action;
        }
    }
}
