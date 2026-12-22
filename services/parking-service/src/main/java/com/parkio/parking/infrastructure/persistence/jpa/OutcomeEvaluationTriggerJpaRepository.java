package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.infrastructure.persistence.entity.OutcomeEvaluationTriggerEntity;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface OutcomeEvaluationTriggerJpaRepository extends JpaRepository<OutcomeEvaluationTriggerEntity, UUID> {

    boolean existsByEvaluationId(UUID evaluationId);

    /** A claim's trigger counts as pending once it was created by {@code claimsUntil}. */
    @Query(value = """
            SELECT id FROM outcome_evaluation_triggers
            WHERE processed = false AND dead_lettered = false
              AND (trigger_type <> 'CLAIM' OR created_at <= :claimsUntil)
            ORDER BY created_at, id
            LIMIT :limit
            """, nativeQuery = true)
    List<UUID> findPendingIds(@Param("claimsUntil") Instant claimsUntil, @Param("limit") int limit);

    /** Processed without an outcome: the reader of every image leaves the row alone, and retention takes it. */
    @Modifying(flushAutomatically = true)
    @Query(value = """
            UPDATE outcome_evaluation_triggers SET processed = true, processed_at = :withdrawnAt
            WHERE parking_spot_id = :parkingSpotId AND trigger_type = 'CLAIM' AND trigger_reference = :triggerReference
              AND processed = false AND dead_lettered = false
            """, nativeQuery = true)
    int withdrawClaim(@Param("parkingSpotId") UUID parkingSpotId, @Param("triggerReference") UUID triggerReference,
                      @Param("withdrawnAt") Instant withdrawnAt);

    /** The row while it is pending; another instance's transaction holding it is skipped, not awaited. */
    @Query(value = """
            SELECT * FROM outcome_evaluation_triggers
            WHERE id = :id AND processed = false AND dead_lettered = false
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    Optional<OutcomeEvaluationTriggerEntity> lockPending(@Param("id") UUID id);
}