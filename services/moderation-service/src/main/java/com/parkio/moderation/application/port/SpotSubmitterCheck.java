package com.parkio.moderation.application.port;

import java.util.UUID;

/**
 * Asks parking-service, which owns the spots, whether a user submitted a spot (#808): a moderator
 * may not decide on a spot they submitted. Only the yes or no crosses the service boundary, never
 * the owner id.
 *
 * <p>Fails closed: when parking-service cannot answer, the adapter throws a
 * {@code ModerationException} with {@code PARKING_UNAVAILABLE} instead of guessing, so no decision
 * that needs the check is recorded without it.
 */
public interface SpotSubmitterCheck {

    /** parking-service's answer about one spot and one user. */
    enum Answer {
        SUBMITTED,
        NOT_SUBMITTED,
        /** parking-service does not know the spot: never created, or erased since. */
        UNKNOWN_SPOT
    }

    Answer check(UUID spotId, UUID userId);

    /**
     * True when {@code userId} submitted {@code spotId}. False for any other user, and for a spot
     * parking-service does not know (never created, or erased since): nobody submitted it.
     */
    default boolean isSubmittedBy(UUID spotId, UUID userId) {
        return check(spotId, userId) == Answer.SUBMITTED;
    }
}
