package com.parkio.moderation.application.port;

import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Which spot a media object belongs to (#821). ai-validation reports a spot photo twice: once
 * for the upload, with no spot id, and once for the spot. The result that carries both ids
 * links them here, so a later result for the media alone is known to be about that spot.
 */
public interface MediaSpotLinkRepository {

    /**
     * Records that the media belongs to the spot. A media object keeps its link, except that it
     * follows a re-share: it moves to a spot whose review has not failed from one whose review failed
     * or that was created earlier ({@code spot_owners}).
     */
    void link(UUID mediaId, UUID parkingSpotId, Instant linkedAt);

    /** The spot the media belongs to, if a result has linked them. */
    Optional<UUID> findSpotOf(UUID mediaId);

    /** The media objects linked to the spot; normally one. */
    List<UUID> findMediaOf(UUID parkingSpotId);
}
