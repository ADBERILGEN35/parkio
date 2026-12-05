package com.parkio.moderation.application.port;

import java.time.Instant;
import java.util.UUID;

/**
 * Serializes the moderation of one parking spot (#814). A use case that opens, moves, decides or
 * expires a case about a spot takes the spot's lock first, inside its transaction, and holds it
 * until the transaction ends. So the spot's review failure and anything that would open a case on
 * the spot (an AI result, a community signal, a report) or decide it never interleave: whichever
 * commits first is seen by the other.
 *
 * <p>Without it, under READ COMMITTED, an AI result could check the spot before a concurrent
 * review failure commits and open a case that the failure handler cannot see yet. The case would
 * then stay open on a spot that takes no decision.
 *
 * <p>Every other use case locks one spot. Account erasure locks each spot of the erased owner
 * (#841), so it takes them in ascending spot-id order; a second transaction that ever locks more
 * than one spot must use the same order, or the two can deadlock.
 */
public interface SpotModerationLock {

    /** Blocks until this transaction holds the spot's lock. Re-entrant within the transaction. */
    void lock(UUID parkingSpotId);

    /**
     * {@link #lock(UUID)}, but a lock row this has to create is stamped {@code createdAtIfNew}
     * instead of the clock's time. Account erasure locks with a time taken from the spot's case
     * (#841): nothing erasure writes may carry the time of the erasure, which the erasure tombstone
     * keeps next to the user id.
     */
    void lock(UUID parkingSpotId, Instant createdAtIfNew);
}
