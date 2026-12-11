package com.parkio.notification.infrastructure.persistence.jpa;

import com.parkio.notification.infrastructure.persistence.entity.HeldDecisionFactEntity;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Modifying;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface HeldDecisionFactJpaRepository extends JpaRepository<HeldDecisionFactEntity, UUID> {

    @Query("SELECT f FROM HeldDecisionFactEntity f WHERE f.decisionId = :decisionId ORDER BY f.heldAt, f.id")
    List<HeldDecisionFactEntity> findByDecisionIdOldestFirst(@Param("decisionId") UUID decisionId);

    @Modifying(flushAutomatically = true, clearAutomatically = true)
    @Query("DELETE FROM HeldDecisionFactEntity f WHERE f.decisionId = :decisionId")
    int deleteByDecisionId(@Param("decisionId") UUID decisionId);
}
