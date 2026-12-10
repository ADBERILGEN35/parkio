package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.AppealRepository;
import com.parkio.moderation.domain.Appeal;
import com.parkio.moderation.domain.AppealStatus;
import com.parkio.moderation.infrastructure.persistence.jpa.AppealJpaRepository;
import com.parkio.moderation.infrastructure.persistence.mapper.ModerationPersistenceMapper;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.stereotype.Component;

/** Adapts the {@link AppealRepository} port to Spring Data JPA. */
@Component
public class AppealRepositoryAdapter implements AppealRepository {

    private final AppealJpaRepository jpa;

    public AppealRepositoryAdapter(AppealJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public Appeal save(Appeal appeal) {
        return ModerationPersistenceMapper.toDomain(jpa.save(ModerationPersistenceMapper.toEntity(appeal)));
    }

    @Override
    public Optional<Appeal> findById(UUID id) {
        return jpa.findById(id).map(ModerationPersistenceMapper::toDomain);
    }

    @Override
    public boolean existsByCaseIdAndAppealUserId(UUID caseId, UUID appealUserId) {
        return jpa.existsByCaseIdAndAppealUserId(caseId, appealUserId);
    }

    @Override
    public List<Appeal> findRecent(int page, int size) {
        return jpa.findStatusFirst(AppealStatus.OPEN, PageRequest.of(page, size)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<Appeal> findByStatus(AppealStatus status, int page, int size) {
        return jpa.findByStatusOrderByCreatedAtDescIdAsc(status, PageRequest.of(page, size)).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<Appeal> findByAppealUserIdAndCaseIdIn(UUID appealUserId, Collection<UUID> caseIds) {
        return jpa.findByAppealUserIdAndCaseIdIn(appealUserId, caseIds).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }
}
