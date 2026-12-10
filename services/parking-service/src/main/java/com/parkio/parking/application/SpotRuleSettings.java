package com.parkio.parking.application;

import java.time.Duration;
import java.util.Objects;

/**
 * Switches of the community and moderation rules on published spots, supplied by infrastructure from
 * {@code parkio.parking.*}, so the application layer does not depend on Spring configuration types.
 *
 * @param singleReportHides        one negative report hides a spot (the visibility rule before the warning)
 * @param claimUndoWindow          how long after a claim cancelling its record re-opens the spot; zero = off
 * @param suspensionEndsOpenSpots  a suspension of the owner ends the owner's open spots
 * @param confirmRejectionAfterEnd a moderator's rejection reaching a published spot that has ended is confirmed
 */
public record SpotRuleSettings(
        boolean singleReportHides,
        Duration claimUndoWindow,
        boolean suspensionEndsOpenSpots,
        boolean confirmRejectionAfterEnd) {

    /** The documented defaults. */
    public static final SpotRuleSettings DEFAULTS =
            new SpotRuleSettings(false, Duration.ofMinutes(5), true, true);

    public SpotRuleSettings {
        Objects.requireNonNull(claimUndoWindow, "claimUndoWindow");
        if (claimUndoWindow.isNegative()) {
            throw new IllegalArgumentException("claimUndoWindow must not be negative");
        }
    }

    public boolean claimUndoEnabled() {
        return !claimUndoWindow.isZero();
    }
}
