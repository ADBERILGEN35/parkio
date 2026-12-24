package com.parkio.moderation.infrastructure.persistence.jpa;

import com.parkio.moderation.infrastructure.persistence.entity.SharerCaseLinkEntity;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface SharerCaseLinkJpaRepository extends JpaRepository<SharerCaseLinkEntity, UUID> {

    List<SharerCaseLinkEntity> findByCaseIdOrderByCreatedAtAscIdAsc(UUID caseId);

    List<SharerCaseLinkEntity> findByParkingSpotIdOrderByCreatedAtAscIdAsc(UUID parkingSpotId);
}
