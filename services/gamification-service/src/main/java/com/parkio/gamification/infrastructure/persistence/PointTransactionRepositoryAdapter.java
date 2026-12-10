package com.parkio.gamification.infrastructure.persistence;

import com.parkio.gamification.application.port.PointTransactionRepository;
import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import com.parkio.gamification.infrastructure.persistence.jpa.PointTransactionJpaRepository;
import com.parkio.gamification.infrastructure.persistence.mapper.GamificationPersistenceMapper;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/** Adapts the {@link PointTransactionRepository} port to Spring Data JPA. */
@Component
public class PointTransactionRepositoryAdapter implements PointTransactionRepository {

    private final PointTransactionJpaRepository jpa;

    public PointTransactionRepositoryAdapter(PointTransactionJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public PointTransaction save(PointTransaction transaction) {
        // Flushed so a second refund of the same entry fails here, inside the handler, on the unique index.
        return GamificationPersistenceMapper.toDomain(
                jpa.saveAndFlush(GamificationPersistenceMapper.toEntity(transaction)));
    }

    @Override
    public boolean existsByIdempotencyKey(String idempotencyKey) {
        return jpa.existsByIdempotencyKey(idempotencyKey);
    }

    @Override
    public boolean existsForSpot(UUID userId, UUID spotId, PointSourceType sourceType) {
        return jpa.existsByUserIdAndRelatedSpotIdAndSourceType(userId, spotId, sourceType);
    }

    @Override
    public List<PointTransaction> findRecentByUserId(UUID userId, int limit) {
        return jpa.findByUserIdOrderByCreatedAtDesc(userId, PageRequest.of(0, limit)).stream()
                .map(GamificationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<PointTransaction> findUnreversedForSpot(UUID userId, UUID spotId, PointSourceType sourceType,
                                                        PointDirection direction) {
        return jpa.findUnreversedForSpot(userId, spotId, sourceType, direction).stream()
                .map(GamificationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<PointTransaction> findUnreversedDeductionsForCase(UUID userId, UUID caseId) {
        return jpa.findUnreversedDeductionsForCase(userId, caseId).stream()
                .map(GamificationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public boolean existsRefundCausedBy(UUID eventId) {
        return jpa.existsByRelatedEventIdAndReversesTransactionIdIsNotNull(eventId);
    }
}
