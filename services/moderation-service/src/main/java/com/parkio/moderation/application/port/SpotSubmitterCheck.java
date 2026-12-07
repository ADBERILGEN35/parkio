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

    /**
     * True when {@code userId} submitted {@code spotId}. False for any other user, and for a spot
     * parking-service does not know (never created, or erased since): nobody submitted it.
     */
    boolean isSubmittedBy(UUID spotId, UUID userId);
}
