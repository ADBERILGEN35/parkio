package com.parkio.media.application.port;

import java.util.Collection;
import java.util.Set;
import java.util.UUID;

/**
 * Asks parking-service, the owner of spots, which photos a spot uses (any spot that did not end in a
 * failed review). Deleting a photo cannot be undone, so only a complete, well-formed answer counts:
 * every other outcome throws {@link UsageUnknownException} and the caller keeps the photos.
 */
public interface SpotMediaUsage {

    /** Most ids one question may carry (parking-service's limit). */
    int MAX_IDS_PER_QUESTION = 200;

    /**
     * The ids among {@code mediaIds} (at most {@link #MAX_IDS_PER_QUESTION}) that a spot uses; every
     * other asked id is used by no spot.
     *
     * @throws UsageUnknownException when parking-service cannot be asked or its answer is not clear
     */
    Set<UUID> inUse(Collection<UUID> mediaIds);

    /** No clear answer: unreachable, timed out, an error status, or a malformed or partial answer. */
    class UsageUnknownException extends RuntimeException {

        public UsageUnknownException(String message) {
            super(message);
        }
    }
}
