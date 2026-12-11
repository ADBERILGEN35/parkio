package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotViewLogEntity;
import java.time.Instant;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ParkingSpotViewLogJpaRepository extends JpaRepository<ParkingSpotViewLogEntity, UUID> {

    /** Reads only the spot's views since {@code after} through the index on (spot_id, created_at). */
    boolean existsBySpotIdAndViewerUserIdAndCreatedAtAfter(UUID spotId, UUID viewerUserId, Instant after);
}
