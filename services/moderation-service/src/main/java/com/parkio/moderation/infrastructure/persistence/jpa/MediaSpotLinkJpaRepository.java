package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.MediaSpotLinkEntity;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MediaSpotLinkJpaRepository extends JpaRepository<MediaSpotLinkEntity, UUID> {

    /** Inserts the link unless the media already has one (the first link is kept). */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            INSERT INTO media_spot_links (media_id, parking_spot_id, linked_at)
            VALUES (:mediaId, :parkingSpotId, :linkedAt)
            ON CONFLICT (media_id) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("mediaId") UUID mediaId,
                       @Param("parkingSpotId") UUID parkingSpotId,
                       @Param("linkedAt") Instant linkedAt);
}
