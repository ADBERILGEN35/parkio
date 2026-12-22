package com.parkio.parking.application.port;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Which ended spots moderation-service still needs: a waiting case, a decision inside its appeal window, an open appeal. */
public interface ModerationSpotHolds {

    /** The most ids moderation-service accepts in one question. */
    int MAX_IDS_PER_QUESTION = 200;

    /** An ended spot and the photo it references (null when it has none), which can have a case of its own. */
    record AskedSpot(UUID spotId, UUID mediaId) {
    }

    /**
     * The ids of the given spots that must stay.
     *
     * @throws HoldsUnknownException when moderation-service gave no clear answer; then none may be deleted
     */
    Set<UUID> heldSpots(List<AskedSpot> spots);

    /** No clear answer: unreachable, an error status, or a body without the list. */
    class HoldsUnknownException extends RuntimeException {
        public HoldsUnknownException(String message) {
            super(message);
        }
    }
}
