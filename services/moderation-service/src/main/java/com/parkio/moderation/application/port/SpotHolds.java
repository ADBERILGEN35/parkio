package com.parkio.moderation.application.port;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Which spots moderation still needs, asked by parking-service before it deletes ended spots (D-C4). */
public interface SpotHolds {

    int MAX_IDS_PER_QUESTION = 200;

    /** A spot and the photo it references, null when it has none. */
    record AskedSpot(UUID spotId, UUID mediaId) {
    }

    /**
     * The ids of the given spots that have, for themselves or for one of their photos, a case that waits, a
     * case closed so recently that its decision can still be appealed, or an open appeal. The photos are the
     * one asked with the spot and those linked to it here; links exist only since V16.
     */
    Set<UUID> heldSpots(List<AskedSpot> spots);
}
