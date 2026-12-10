package com.parkio.gamification.infrastructure.persistence.jpa;

import com.parkio.gamification.infrastructure.persistence.entity.TrustAdjustmentEntity;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface TrustAdjustmentJpaRepository extends JpaRepository<TrustAdjustmentEntity, UUID> {

    boolean existsByIdempotencyKey(String idempotencyKey);

    Optional<TrustAdjustmentEntity> findByIdempotencyKey(String idempotencyKey);

    /** Original entries only: a refund names what it reverses or, for a loss older than the ledger, has a refund key. */
    @Query("""
            SELECT a FROM TrustAdjustmentEntity a
            WHERE a.userId = :userId AND a.relatedCaseId = :caseId AND a.ruleKey = :ruleKey
              AND a.reversesAdjustmentId IS NULL AND a.idempotencyKey NOT LIKE 'refund:%'
            ORDER BY a.createdAt DESC
            """)
    List<TrustAdjustmentEntity> findOriginalsForCase(@Param("userId") UUID userId, @Param("caseId") UUID caseId,
                                                     @Param("ruleKey") String ruleKey);

    boolean existsByReversesAdjustmentId(UUID reversesAdjustmentId);

    boolean existsByRelatedEventId(UUID relatedEventId);
}
