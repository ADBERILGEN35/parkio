package com.parkio.gamification.infrastructure.persistence;

import com.parkio.gamification.application.port.TrustAdjustmentRepository;
import com.parkio.gamification.domain.TrustAdjustment;
import com.parkio.gamification.infrastructure.persistence.jpa.TrustAdjustmentJpaRepository;
import com.parkio.gamification.infrastructure.persistence.mapper.GamificationPersistenceMapper;
import java.util.Optional;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link TrustAdjustmentRepository} port to Spring Data JPA. */
@Component
public class TrustAdjustmentRepositoryAdapter implements TrustAdjustmentRepository {

    private final TrustAdjustmentJpaRepository jpa;

    public TrustAdjustmentRepositoryAdapter(TrustAdjustmentJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public TrustAdjustment save(TrustAdjustment adjustment) {
        // Flushed so a duplicate key fails inside the handler's transaction, before its events commit.
        return GamificationPersistenceMapper.toDomain(
                jpa.saveAndFlush(GamificationPersistenceMapper.toEntity(adjustment)));
    }

    @Override
    public boolean existsByIdempotencyKey(String idempotencyKey) {
        return jpa.existsByIdempotencyKey(idempotencyKey);
    }

    @Override
    public Optional<TrustAdjustment> findByIdempotencyKey(String idempotencyKey) {
        return jpa.findByIdempotencyKey(idempotencyKey).map(GamificationPersistenceMapper::toDomain);
    }

    @Override
    public Optional<TrustAdjustment> findOriginalForCase(UUID userId, UUID caseId, String ruleKey) {
        return jpa.findOriginalsForCase(userId, caseId, ruleKey).stream()
                .findFirst()
                .map(GamificationPersistenceMapper::toDomain);
    }

    @Override
    public boolean isReversed(UUID adjustmentId) {
        return jpa.existsByReversesAdjustmentId(adjustmentId);
    }

    @Override
    public boolean existsByRelatedEventId(UUID eventId) {
        return jpa.existsByRelatedEventId(eventId);
    }
}
