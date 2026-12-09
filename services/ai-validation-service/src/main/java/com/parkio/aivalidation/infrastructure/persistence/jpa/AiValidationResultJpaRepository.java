package com.parkio.aivalidation.infrastructure.persistence.jpa;

import com.parkio.aivalidation.infrastructure.persistence.entity.AiValidationResultEntity;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface AiValidationResultJpaRepository extends JpaRepository<AiValidationResultEntity, UUID> {

    List<AiValidationResultEntity> findByMediaIdOrderByCreatedAtDesc(UUID mediaId);

    Optional<AiValidationResultEntity> findFirstByMediaIdOrderByCreatedAtDesc(UUID mediaId);

    List<AiValidationResultEntity> findByParkingSpotIdOrderByCreatedAtDesc(UUID parkingSpotId);
}
