package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.infrastructure.persistence.entity.ModerationCaseEntity;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ModerationCaseJpaRepository extends JpaRepository<ModerationCaseEntity, UUID> {

    Optional<ModerationCaseEntity> findFirstByTargetTypeAndTargetIdAndStatusIn(
            ModerationTargetType targetType, UUID targetId, List<ModerationStatus> statuses);

    /** Whether a case on the target was resolved with one of {@code actions}. */
    boolean existsByTargetTypeAndTargetIdAndResolutionActionIn(
            ModerationTargetType targetType, UUID targetId, List<ModerationAction> actions);

    List<ModerationCaseEntity> findTop200ByOrderByOpenedAtDesc();

    List<ModerationCaseEntity> findByStatusOrderByOpenedAtDesc(ModerationStatus status);

    /** Top 50: {@code ModerationCaseRepository.CASES_ABOUT_USER_LIMIT}. */
    List<ModerationCaseEntity> findTop50ByTargetTypeAndTargetIdAndStatusOrderByResolvedAtDesc(
            ModerationTargetType targetType, UUID targetId, ModerationStatus status);
}
