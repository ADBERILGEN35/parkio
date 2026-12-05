package com.parkio.moderation.domain;

/** Lifecycle of a moderation case. */
public enum ModerationStatus {
    /** Newly opened, awaiting a moderator. */
    OPEN,
    /** Assigned to a moderator and under review. */
    IN_REVIEW,
    /** Closed with a decision/action upheld. */
    RESOLVED,
    /** Closed as dismissed — no violation found. */
    REJECTED,
    /**
     * Closed without a decision (#814): the spot's review ended in parking-service
     * ({@code ParkingSpotReviewFailed}) first. The spot is never published and parking-service
     * ignores any decision about it, so the case takes none.
     */
    EXPIRED;

    public boolean isTerminal() {
        return this == RESOLVED || this == REJECTED || this == EXPIRED;
    }
}
