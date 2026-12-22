package com.parkio.parking.application.port;

import java.util.List;
import java.util.Set;
import java.util.UUID;

/** Which ended spots moderation-service still needs: a waiting case, a decision inside its appeal window, an open appeal. */
public interface ModerationSpotHolds {

    /** The most ids moderation-service accepts in one question. */
    int MAX_IDS_PER_QUESTION = 200;

    /**
     * The given spots that must stay.
     *
     * @throws HoldsUnknownException when moderation-service gave no clear answer; then none may be deleted
     */
    Set<UUID> heldSpots(List<UUID> spotIds);

    /** No clear answer: unreachable, an error status, or a body without the list. */
    class HoldsUnknownException extends RuntimeException {
        public HoldsUnknownException(String message) {
            super(message);
        }
    }
}
