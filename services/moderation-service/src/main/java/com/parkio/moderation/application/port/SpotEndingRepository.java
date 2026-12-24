package com.parkio.moderation.application.port;

import java.time.Instant;
import java.util.Collection;
import java.util.Map;
import java.util.UUID;

/**
 * The published spots that ended in parking-service while they lived (their time ran out, drivers
 * reported them filled, someone claimed them, or their owner took them back). A case about such a spot
 * stays open and decidable (a moderator's rejection still counts); staff see on the case that the spot
 * has ended.
 */
public interface SpotEndingRepository {

    /** How a spot ended, as parking-service reported it. */
    record SpotEnding(UUID parkingSpotId, String reason, Instant endedAt) {
    }

    /** Records the spot's end. The first end of a spot is kept. */
    void record(UUID parkingSpotId, String reason, Instant endedAt, Instant recordedAt);

    /** Forgets a recorded claim of the spot: the claim was undone and the spot lives again. */
    void forgetClaim(UUID parkingSpotId);

    /** The recorded ends of the given spots, by spot id; spots that did not end are absent. */
    Map<UUID, SpotEnding> findBySpotIds(Collection<UUID> parkingSpotIds);
}
