package com.parkio.notification.application.port;

import java.time.Instant;
import java.util.Map;
import java.util.UUID;

/**
 * What a user may be told about a decision, held while the decision's notice is not there yet (C16). An event that
 * may not create the notice alone, such as the owner's points taken back before the undo of the claim arrives, leaves
 * its facts here, and the event that creates the notice folds them in. Removed with the user's other data by account
 * erasure, and with the notification retention when no notice ever comes.
 */
public interface HeldDecisionFactRepository {

    /** Holds the facts for the user until the decision's notice is created. */
    void hold(UUID decisionId, UUID userId, Map<String, String> facts, Instant heldAt);

    /**
     * The facts held for the user about the decision, oldest first, a later fact over an earlier one of the same key.
     * Every fact held about the decision goes, the user's and anyone else's: once the notice exists, a later event
     * joins it or is told on its own, and nothing waits any more.
     */
    Map<String, String> release(UUID decisionId, UUID userId);
}
