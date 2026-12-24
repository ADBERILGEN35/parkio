package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotClaimEntity;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ParkingSpotClaimJpaRepository extends JpaRepository<ParkingSpotClaimEntity, UUID> {

    @Query("""
            SELECT claim.claimedAt
            FROM ParkingSpotClaimEntity claim
            WHERE claim.userId = :userId
              AND claim.claimedAt > :after
            ORDER BY claim.claimedAt DESC
            """)
    List<Instant> findClaimTimesNewestFirst(
            @Param("userId") UUID userId, @Param("after") Instant after, Pageable pageable);

    boolean existsByUserIdAndSpotIdAndGivenBackAtIsNotNull(UUID userId, UUID spotId);

    @Modifying(flushAutomatically = true)
    @Query("UPDATE ParkingSpotClaimEntity claim SET claim.givenBackAt = :givenBackAt WHERE claim.id = :id")
    int markGivenBack(@Param("id") UUID id, @Param("givenBackAt") Instant givenBackAt);
}
