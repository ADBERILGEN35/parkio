package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.infrastructure.persistence.entity.ModerationCaseEntity;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ModerationCaseJpaRepository extends JpaRepository<ModerationCaseEntity, UUID> {

    Optional<ModerationCaseEntity> findFirstByTargetTypeAndTargetIdAndStatusIn(
            ModerationTargetType targetType, UUID targetId, List<ModerationStatus> statuses);

    /** Whether a case on the target was resolved with one of {@code actions}. */
    boolean existsByTargetTypeAndTargetIdAndResolutionActionIn(
            ModerationTargetType targetType, UUID targetId, List<ModerationAction> actions);

    /** Cases in {@code first} before every other case; newest first within each group. */
    @Query("SELECT c FROM ModerationCaseEntity c "
            + "ORDER BY CASE WHEN c.status IN :first THEN 0 ELSE 1 END, c.openedAt DESC, c.id")
    List<ModerationCaseEntity> findAllStatusesFirst(@Param("first") List<ModerationStatus> first, Pageable page);

    List<ModerationCaseEntity> findByStatusOrderByOpenedAtDesc(ModerationStatus status);

    List<ModerationCaseEntity> findByStatusOrderByOpenedAtDescIdAsc(ModerationStatus status, Pageable page);

    /** Top 50: {@code ModerationCaseRepository.CASES_ABOUT_USER_LIMIT}. */
    List<ModerationCaseEntity> findTop50ByTargetTypeAndTargetIdAndStatusOrderByResolvedAtDesc(
            ModerationTargetType targetType, UUID targetId, ModerationStatus status);
}
