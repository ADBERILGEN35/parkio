package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.infrastructure.persistence.jpa.SpotReviewFailureJpaRepository;
import java.time.Instant;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link SpotReviewFailureRepository} port to Spring Data JPA. */
@Component
public class SpotReviewFailureRepositoryAdapter implements SpotReviewFailureRepository {

    private final SpotReviewFailureJpaRepository jpa;

    public SpotReviewFailureRepositoryAdapter(SpotReviewFailureJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public void record(UUID parkingSpotId, String reason, Instant failedAt, Instant recordedAt) {
        jpa.insertIfAbsent(parkingSpotId, reason, failedAt, recordedAt);
    }

    @Override
    public boolean hasFailed(UUID parkingSpotId) {
        return jpa.existsById(parkingSpotId);
    }
}
