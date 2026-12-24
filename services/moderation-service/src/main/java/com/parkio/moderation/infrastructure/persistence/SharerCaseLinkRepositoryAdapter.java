package com.parkio.moderation.infrastructure.persistence;

import com.parkio.moderation.application.port.SharerCaseLinkRepository;
import com.parkio.moderation.domain.SharerCaseLink;
import com.parkio.moderation.infrastructure.persistence.jpa.SharerCaseLinkJpaRepository;
import com.parkio.moderation.infrastructure.persistence.mapper.ModerationPersistenceMapper;
import java.util.List;
import java.util.UUID;
import org.springframework.stereotype.Component;

/** Adapts the {@link SharerCaseLinkRepository} port to Spring Data JPA. */
@Component
public class SharerCaseLinkRepositoryAdapter implements SharerCaseLinkRepository {

    private final SharerCaseLinkJpaRepository jpa;

    public SharerCaseLinkRepositoryAdapter(SharerCaseLinkJpaRepository jpa) {
        this.jpa = jpa;
    }

    @Override
    public SharerCaseLink save(SharerCaseLink link) {
        return ModerationPersistenceMapper.toDomain(jpa.save(ModerationPersistenceMapper.toEntity(link)));
    }

    @Override
    public List<SharerCaseLink> findByCase(UUID caseId) {
        return jpa.findByCaseIdOrderByCreatedAtAscIdAsc(caseId).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<SharerCaseLink> findBySpot(UUID parkingSpotId) {
        return jpa.findByParkingSpotIdOrderByCreatedAtAscIdAsc(parkingSpotId).stream()
                .map(ModerationPersistenceMapper::toDomain)
                .toList();
    }
}
