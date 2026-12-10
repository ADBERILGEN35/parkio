package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.ModerationDecisionEntity;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ModerationDecisionJpaRepository extends JpaRepository<ModerationDecisionEntity, UUID> {

    /** Served by {@code idx_moderation_decisions_case (case_id, created_at)}. */
    List<ModerationDecisionEntity> findByCaseIdIn(Collection<UUID> caseIds);
}
