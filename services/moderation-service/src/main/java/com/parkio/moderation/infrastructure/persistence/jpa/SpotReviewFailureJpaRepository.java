package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.SpotReviewFailureEntity;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface SpotReviewFailureJpaRepository extends JpaRepository<SpotReviewFailureEntity, UUID> {

    /** Records the failure unless the spot already has one (the first record is kept). */
    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query(value = """
            INSERT INTO spot_review_failures (parking_spot_id, reason, failed_at, recorded_at)
            VALUES (:parkingSpotId, :reason, :failedAt, :recordedAt)
            ON CONFLICT (parking_spot_id) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("parkingSpotId") UUID parkingSpotId,
                       @Param("reason") String reason,
                       @Param("failedAt") Instant failedAt,
                       @Param("recordedAt") Instant recordedAt);
}
