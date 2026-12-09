package com.parkio.media.infrastructure.persistence.jpa;

import com.parkio.media.domain.MediaStatus;
import com.parkio.media.infrastructure.persistence.entity.MediaFileEntity;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface MediaFileJpaRepository extends JpaRepository<MediaFileEntity, UUID> {

    Optional<MediaFileEntity> findFirstByOwnerUserIdAndChecksumAndStatusNot(
            UUID ownerUserId, String checksum, MediaStatus status);

    long countByStatus(MediaStatus status);

    long countByOwnerUserIdAndCreatedAtAfter(UUID ownerUserId, Instant createdAt);

    List<MediaFileEntity> findByOwnerUserId(UUID ownerUserId);
}
