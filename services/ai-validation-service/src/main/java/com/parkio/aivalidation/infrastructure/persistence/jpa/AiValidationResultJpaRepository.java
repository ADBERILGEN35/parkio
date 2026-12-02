package com.parkio.aivalidation.infrastructure.persistence.jpa;

import com.parkio.aivalidation.domain.AiValidationStatus;
import com.parkio.aivalidation.infrastructure.persistence.entity.AiValidationResultEntity;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface AiValidationResultJpaRepository extends JpaRepository<AiValidationResultEntity, UUID> {

    List<AiValidationResultEntity> findByMediaIdOrderByCreatedAtDesc(UUID mediaId);

    List<AiValidationResultEntity> findByParkingSpotIdOrderByCreatedAtDesc(UUID parkingSpotId);

    /**
     * Rows with {@code status}, created in [oldestInclusive, newestExclusive), that are still
     * the latest result of their media (no row for the same media is newer, whatever its
     * status or age) and have a finding whose message matches {@code messagePattern}
     * ({@code LIKE}, {@code !} escapes). Oldest first. Superseded rows and rows without the
     * finding are filtered here, so they never use up the page.
     */
    @Query("""
            select r from AiValidationResultEntity r
            where r.status = :status
              and r.createdAt >= :oldestInclusive
              and r.createdAt < :newestExclusive
              and not exists (
                  select 1 from AiValidationResultEntity newer
                  where newer.mediaId = r.mediaId and newer.createdAt > r.createdAt)
              and exists (
                  select 1 from AiValidationFindingEntity f
                  where f.validationResultId = r.id and f.message like :messagePattern escape '!')
            order by r.createdAt asc, r.id asc
            """)
    List<AiValidationResultEntity> findLatestPerMediaWithFindingLike(
            @Param("status") AiValidationStatus status,
            @Param("oldestInclusive") Instant oldestInclusive,
            @Param("newestExclusive") Instant newestExclusive,
            @Param("messagePattern") String messagePattern,
            Pageable pageable);
}
