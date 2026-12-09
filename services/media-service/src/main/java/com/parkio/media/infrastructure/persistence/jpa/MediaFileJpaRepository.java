package com.parkio.media.infrastructure.persistence.jpa;

import com.parkio.media.domain.MediaStatus;
import com.parkio.media.infrastructure.persistence.entity.MediaFileEntity;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface MediaFileJpaRepository extends JpaRepository<MediaFileEntity, UUID> {

    Optional<MediaFileEntity> findFirstByOwnerUserIdAndChecksumAndStatusNot(
            UUID ownerUserId, String checksum, MediaStatus status);

    long countByStatus(MediaStatus status);

    /** Upload times of the owner's files created after {@code since}, deleted ones included, newest first. */
    @Query("select m.createdAt from MediaFileEntity m where m.ownerUserId = :owner and m.createdAt > :since"
            + " order by m.createdAt desc")
    List<Instant> findUploadTimesSince(@Param("owner") UUID owner, @Param("since") Instant since, Pageable page);

    List<MediaFileEntity> findByOwnerUserId(UUID ownerUserId);
}
