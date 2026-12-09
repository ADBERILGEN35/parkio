package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.OutcomeEvaluationTriggerEntity;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface OutcomeEvaluationTriggerJpaRepository extends JpaRepository<OutcomeEvaluationTriggerEntity, UUID> {

    boolean existsByEvaluationId(UUID evaluationId);

    @Query(value = """
            SELECT id FROM outcome_evaluation_triggers
            WHERE processed = false AND dead_lettered = false
            ORDER BY created_at, id
            LIMIT :limit
            """, nativeQuery = true)
    List<UUID> findPendingIds(@Param("limit") int limit);

    /** The row while it is pending; another instance's transaction holding it is skipped, not awaited. */
    @Query(value = """
            SELECT * FROM outcome_evaluation_triggers
            WHERE id = :id AND processed = false AND dead_lettered = false
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    Optional<OutcomeEvaluationTriggerEntity> lockPending(@Param("id") UUID id);
}