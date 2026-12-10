package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.SpotReviewFailureRepository;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.infrastructure.persistence.jpa.SpotReviewFailureJpaRepository;
import com.parkio.moderation.infrastructure.persistence.entity.SpotReviewFailureEntity;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/** Adapts the {@link SpotReviewFailureRepository} port to Spring Data JPA. */
@Component
public class SpotReviewFailureRepositoryAdapter implements SpotReviewFailureRepository {

    /** A case still open: the same statuses {@code ModerationCaseRepository.findActiveByTarget} reads. */
    private static final List<ModerationStatus> OPEN_STATUSES =
            List.of(ModerationStatus.OPEN, ModerationStatus.IN_REVIEW);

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

    @Override
    public Optional<String> findReason(UUID parkingSpotId) {
        return jpa.findReasonById(parkingSpotId);
    }

    @Override
    public Map<UUID, String> findReasons(Collection<UUID> parkingSpotIds) {
        if (parkingSpotIds.isEmpty()) {
            return Map.of();
        }
        return jpa.findAllById(parkingSpotIds).stream().collect(Collectors.toMap(
                SpotReviewFailureEntity::getParkingSpotId, SpotReviewFailureEntity::getReason));
    }

    @Override
    public List<UUID> findFailedSpotsWithAnOpenCase(int limit) {
        return jpa.findFailedSpotsWithCaseIn(ModerationTargetType.PARKING_SPOT, OPEN_STATUSES,
                PageRequest.of(0, limit));
    }
}
