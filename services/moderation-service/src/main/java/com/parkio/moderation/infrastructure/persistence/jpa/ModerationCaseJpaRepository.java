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

    /**
     * The staff case list without a status: waiting cases (OPEN, IN_REVIEW) before every other case, newest
     * first within each group. The statuses are written out, not bound, so the order is the expression
     * {@code idx_moderation_cases_staff_order} (V23) holds and a page reads only its rows.
     */
    String ACTIVE_FIRST_SQL = "SELECT * FROM moderation_cases "
            + "ORDER BY CASE WHEN status IN ('OPEN', 'IN_REVIEW') THEN 0 ELSE 1 END, opened_at DESC, id";

    @Query(value = ACTIVE_FIRST_SQL, nativeQuery = true)
    List<ModerationCaseEntity> findAllActiveFirst(Pageable page);

    List<ModerationCaseEntity> findByStatusOrderByOpenedAtDesc(ModerationStatus status);

    List<ModerationCaseEntity> findByStatusOrderByOpenedAtDescIdAsc(ModerationStatus status, Pageable page);

    /**
     * Cases with {@code status} about the user's account, or about a spot they own and resolved with
     * one of {@code spotRejections}; newest decision first. Served by the target and owner indexes.
     */
    @Query("SELECT c FROM ModerationCaseEntity c WHERE c.status = :status AND ("
            + "(c.targetType = com.parkio.moderation.domain.ModerationTargetType.USER AND c.targetId = :userId)"
            + " OR (c.targetType = com.parkio.moderation.domain.ModerationTargetType.PARKING_SPOT"
            + " AND c.ownerUserId = :userId AND c.resolutionAction IN :spotRejections))"
            + " ORDER BY c.resolvedAt DESC, c.id")
    List<ModerationCaseEntity> findDecisionsAbout(@Param("userId") UUID userId,
                                                  @Param("status") ModerationStatus status,
                                                  @Param("spotRejections") List<ModerationAction> spotRejections,
                                                  Pageable page);

    /**
     * Cases about the target with {@code status} decided with one of {@code actions}, the one decided last first
     * (then the greatest id). Served by the target index.
     */
    @Query("SELECT c FROM ModerationCaseEntity c WHERE c.targetType = :targetType AND c.targetId = :targetId"
            + " AND c.status = :status AND c.resolutionAction IN :actions ORDER BY c.resolvedAt DESC, c.id DESC")
    List<ModerationCaseEntity> findDecisionsOnTargetNewestFirst(@Param("targetType") ModerationTargetType targetType,
                                                                @Param("targetId") UUID targetId,
                                                                @Param("status") ModerationStatus status,
                                                                @Param("actions") List<ModerationAction> actions,
                                                                Pageable page);
}
