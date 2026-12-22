package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.MediaSpotLinkEntity;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MediaSpotLinkJpaRepository extends JpaRepository<MediaSpotLinkEntity, UUID> {

    /**
     * Links the media to the spot. An existing link moves only to a spot whose review has not
     * failed, and only away from a spot whose review failed, that was created earlier, or whose
     * creation this service never saw while the new spot's it did (a spot from before V20): parking-service
     * lets a photo be shared again only after its spot failed review, so the live spot is the one
     * that has not failed, and a late result about the old spot does not take the photo back.
     */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            INSERT INTO media_spot_links (media_id, parking_spot_id, linked_at)
            VALUES (:mediaId, :parkingSpotId, :linkedAt)
            ON CONFLICT (media_id) DO UPDATE
            SET parking_spot_id = EXCLUDED.parking_spot_id, linked_at = EXCLUDED.linked_at
            WHERE media_spot_links.parking_spot_id <> EXCLUDED.parking_spot_id
              AND NOT EXISTS (SELECT 1 FROM spot_review_failures f
                              WHERE f.parking_spot_id = EXCLUDED.parking_spot_id)
              AND (EXISTS (SELECT 1 FROM spot_review_failures f
                           WHERE f.parking_spot_id = media_spot_links.parking_spot_id)
                   OR (SELECT o.created_at FROM spot_owners o WHERE o.parking_spot_id = EXCLUDED.parking_spot_id)
                      > COALESCE((SELECT o.created_at FROM spot_owners o
                                  WHERE o.parking_spot_id = media_spot_links.parking_spot_id),
                                 TIMESTAMPTZ '-infinity'))
            """, nativeQuery = true)
    int upsertLink(@Param("mediaId") UUID mediaId,
                       @Param("parkingSpotId") UUID parkingSpotId,
                       @Param("linkedAt") Instant linkedAt);

    @Query("select l.mediaId from MediaSpotLinkEntity l where l.parkingSpotId = :parkingSpotId order by l.mediaId")
    List<UUID> findMediaIdsBySpotId(@Param("parkingSpotId") UUID parkingSpotId);
}
