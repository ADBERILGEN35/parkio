package com.parkio.media.application.port;

import java.time.Instant;
import java.util.UUID;

/**
 * Records which spot uses a photo, from parking-service's spot events. Each event is applied once
 * (deduplicated by its eventId) and events of different spots may arrive in any order: an attach older
 * than what the row already reflects changes nothing, and a release frees the photo only from the
 * spot that holds it.
 */
public interface MediaAttachments {

    /** The spot created at {@code spotCreatedAt} uses the photo. False when the event was seen before. */
    boolean attach(UUID eventId, UUID mediaId, UUID spotId, Instant spotCreatedAt);

    /** The spot failed review at {@code releasedAt} and no longer holds the photo. False when seen before. */
    boolean release(UUID eventId, UUID mediaId, UUID spotId, Instant releasedAt);

    /**
     * The spot was deleted at {@code deletedAt}: unless another spot holds the photo, the clean-up takes it at
     * its next run. False when seen before.
     */
    boolean spotDeleted(UUID eventId, UUID mediaId, UUID spotId, Instant deletedAt);
}
