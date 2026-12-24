package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.port.ParkingSpotClaimRepository;
import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotClaimEntity;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotClaimJpaRepository;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/** Adapts the {@link ParkingSpotClaimRepository} port to Spring Data JPA. */
@Component
public class ParkingSpotClaimRepositoryAdapter implements ParkingSpotClaimRepository {

    private final ParkingSpotClaimJpaRepository jpa;

    public ParkingSpotClaimRepositoryAdapter(ParkingSpotClaimJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public void save(UUID recordId, UUID userId, UUID spotId, Instant claimedAt) {
        jpa.save(new ParkingSpotClaimEntity(recordId, userId, spotId, claimedAt));
    }

    @Override
    public List<Instant> findClaimTimesNewestFirst(UUID userId, Instant after, int limit) {
        return jpa.findClaimTimesNewestFirst(userId, after, PageRequest.of(0, limit));
    }

    @Override
    public void markGivenBack(UUID recordId, Instant givenBackAt) {
        jpa.markGivenBack(recordId, givenBackAt);
    }

    @Override
    public boolean existsGivenBack(UUID spotId, UUID userId) {
        return jpa.existsByUserIdAndSpotIdAndGivenBackAtIsNotNull(userId, spotId);
    }
}
