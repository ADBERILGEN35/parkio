package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.AppealEntity;
import java.util.Collection;
import java.util.List;
import java.util.UUID;
import com.parkio.moderation.domain.AppealStatus;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AppealJpaRepository extends JpaRepository<AppealEntity, UUID> {

    boolean existsByCaseIdAndAppealUserId(UUID caseId, UUID appealUserId);

    /** Appeals in {@code first} before every other appeal; newest first within each group. */
    @Query("SELECT a FROM AppealEntity a "
            + "ORDER BY CASE WHEN a.status = :first THEN 0 ELSE 1 END, a.createdAt DESC, a.id")
    List<AppealEntity> findStatusFirst(@Param("first") AppealStatus first, Pageable page);

    /** Served by {@code idx_appeals_status (status, created_at)}. */
    List<AppealEntity> findByStatusOrderByCreatedAtDescIdAsc(AppealStatus status, Pageable page);

    List<AppealEntity> findByAppealUserIdAndCaseIdIn(UUID appealUserId, Collection<UUID> caseIds);
}
