package com.parkio.gamification.infrastructure.persistence.jpa;

import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.infrastructure.persistence.entity.PointTransactionEntity;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface PointTransactionJpaRepository extends JpaRepository<PointTransactionEntity, UUID> {

    boolean existsByIdempotencyKey(String idempotencyKey);

    boolean existsByUserIdAndRelatedSpotIdAndSourceType(UUID userId, UUID relatedSpotId, PointSourceType sourceType);

    List<PointTransactionEntity> findByUserIdOrderByCreatedAtDesc(UUID userId, Pageable pageable);

    @Query("""
            SELECT t FROM PointTransactionEntity t
            WHERE t.userId = :userId AND t.relatedSpotId = :spotId AND t.sourceType = :sourceType
              AND t.direction = :direction AND t.reversesTransactionId IS NULL
              AND NOT EXISTS (SELECT r.id FROM PointTransactionEntity r WHERE r.reversesTransactionId = t.id)
            ORDER BY t.createdAt DESC
            """)
    List<PointTransactionEntity> findUnreversedForSpot(@Param("userId") UUID userId,
                                                       @Param("spotId") UUID spotId,
                                                       @Param("sourceType") PointSourceType sourceType,
                                                       @Param("direction") PointDirection direction);

    @Query("""
            SELECT t FROM PointTransactionEntity t
            WHERE t.userId = :userId AND t.relatedCaseId = :caseId
              AND t.direction = com.parkio.gamification.domain.PointDirection.DEDUCTED
              AND t.reversesTransactionId IS NULL
              AND NOT EXISTS (SELECT r.id FROM PointTransactionEntity r WHERE r.reversesTransactionId = t.id)
            ORDER BY t.createdAt DESC
            """)
    List<PointTransactionEntity> findUnreversedDeductionsForCase(@Param("userId") UUID userId,
                                                                 @Param("caseId") UUID caseId);

    boolean existsByRelatedEventIdAndReversesTransactionIdIsNotNull(UUID relatedEventId);
}
