package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.SpotModerationLockEntity;
import jakarta.persistence.LockModeType;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface SpotModerationLockJpaRepository extends JpaRepository<SpotModerationLockEntity, UUID> {

    /**
     * Creates the spot's row unless it exists. A concurrent transaction that is creating the same
     * row makes this wait until it ends, then do nothing.
     */
    @Modifying(flushAutomatically = true)
    @Query(value = """
            INSERT INTO spot_moderation_locks (parking_spot_id, created_at)
            VALUES (:parkingSpotId, :createdAt)
            ON CONFLICT (parking_spot_id) DO NOTHING
            """, nativeQuery = true)
    int insertIfAbsent(@Param("parkingSpotId") UUID parkingSpotId, @Param("createdAt") Instant createdAt);

    /** Locks the spot's row until the transaction ends ({@code SELECT ... FOR UPDATE}). */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select l from SpotModerationLockEntity l where l.parkingSpotId = :parkingSpotId")
    Optional<SpotModerationLockEntity> lockRow(@Param("parkingSpotId") UUID parkingSpotId);
}
