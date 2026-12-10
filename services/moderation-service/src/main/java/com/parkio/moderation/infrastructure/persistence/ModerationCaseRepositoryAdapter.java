package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.ModerationCaseRepository;
import com.parkio.moderation.domain.ModerationAction;
import com.parkio.moderation.domain.ModerationCase;
import com.parkio.moderation.domain.ModerationStatus;
import com.parkio.moderation.domain.ModerationTargetType;
import com.parkio.moderation.infrastructure.persistence.jpa.ModerationCaseJpaRepository;
import com.parkio.moderation.infrastructure.persistence.mapper.ModerationPersistenceMapper;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/** Adapts the {@link ModerationCaseRepository} port to Spring Data JPA. */
@Component
public class ModerationCaseRepositoryAdapter implements ModerationCaseRepository {

    private static final List<ModerationStatus> ACTIVE_STATUSES =
            List.of(ModerationStatus.OPEN, ModerationStatus.IN_REVIEW);

    /** Resolutions that send a spot decision to parking-service (see {@code resolveCase}). */
    private static final List<ModerationAction> SPOT_DECISION_ACTIONS =
            List.of(ModerationAction.APPROVE, ModerationAction.REJECT, ModerationAction.MARK_RISKY);

    /** The spot decisions that cost the spot's owner something (see {@code ModerationAction.isSpotRejection}). */
    private static final List<ModerationAction> SPOT_REJECTIONS =
            List.of(ModerationAction.REJECT, ModerationAction.MARK_RISKY);

    /** The decisions that change an account's status (D-A5). */
    private static final List<ModerationAction> ACCOUNT_STATUS_DECISIONS =
            List.of(ModerationAction.SUSPEND_USER, ModerationAction.RESTORE_USER);

    private final ModerationCaseJpaRepository jpa;

    public ModerationCaseRepositoryAdapter(ModerationCaseJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public ModerationCase save(ModerationCase moderationCase) {
        return ModerationPersistenceMapper.toDomain(jpa.save(ModerationPersistenceMapper.toEntity(moderationCase)));
    }

    @Override
    public Optional<ModerationCase> findById(UUID id) {
        return jpa.findById(id).map(ModerationPersistenceMapper::toDomain);
    }

    @Override
    public List<ModerationCase> findAllById(Collection<UUID> ids) {
        if (ids.isEmpty()) {
            return List.of();
        }
        return jpa.findAllById(ids).stream().map(ModerationPersistenceMapper::toDomain).toList();
    }

    @Override
    public Optional<ModerationCase> findActiveByTarget(ModerationTargetType targetType, UUID targetId) {
        return jpa.findFirstByTargetTypeAndTargetIdAndStatusIn(targetType, targetId, ACTIVE_STATUSES)
                .map(ModerationPersistenceMapper::toDomain);
    }

    @Override
    public boolean hasSpotDecision(UUID spotId) {
        return jpa.existsByTargetTypeAndTargetIdAndResolutionActionIn(
                ModerationTargetType.PARKING_SPOT, spotId, SPOT_DECISION_ACTIONS);
    }

    @Override
    public List<ModerationCase> findRecent(int page, int size) {
        return jpa.findAllActiveFirst(PageRequest.of(page, size)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<ModerationCase> findByStatus(ModerationStatus status, int page, int size) {
        return jpa.findByStatusOrderByOpenedAtDescIdAsc(status, PageRequest.of(page, size)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<ModerationCase> findByStatus(ModerationStatus status) {
        return jpa.findByStatusOrderByOpenedAtDesc(status).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<ModerationCase> findDecisionsAbout(UUID userId) {
        return jpa.findDecisionsAbout(userId, ModerationStatus.RESOLVED, SPOT_REJECTIONS,
                        PageRequest.of(0, CASES_ABOUT_USER_LIMIT)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public Optional<ModerationCase> findLatestAccountStatusDecision(UUID userId) {
        return jpa.findDecisionsOnTargetNewestFirst(ModerationTargetType.USER, userId, ModerationStatus.RESOLVED,
                        ACCOUNT_STATUS_DECISIONS, PageRequest.of(0, 1)).stream()
                .findFirst()
                .map(ModerationPersistenceMapper::toDomain);
    }
}
