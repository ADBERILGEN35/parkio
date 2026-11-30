package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotSearchLogEntity;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ParkingSpotSearchLogJpaRepository extends JpaRepository<ParkingSpotSearchLogEntity, UUID> {

    /** Served by {@code idx_parking_spot_search_logs_searcher (searcher_user_id, created_at)}. */
    List<ParkingSpotSearchLogEntity> findBySearcherUserIdAndCreatedAtAfter(UUID searcherUserId, Instant since);
}
