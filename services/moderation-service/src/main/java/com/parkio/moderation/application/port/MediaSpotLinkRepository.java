package com.parkio.moderation.application.port;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * Which spot a media object belongs to (#821). ai-validation reports a spot photo twice: once
 * for the upload, with no spot id, and once for the spot. The result that carries both ids
 * links them here, so a later result for the media alone is known to be about that spot.
 */
public interface MediaSpotLinkRepository {

    /** Records that the media belongs to the spot. The first link of a media object is kept. */
    void link(UUID mediaId, UUID parkingSpotId, Instant linkedAt);

    /** The spot the media belongs to, if a result has linked them. */
    Optional<UUID> findSpotOf(UUID mediaId);
}
