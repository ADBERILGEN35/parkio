package com.parkio.parking.infrastructure.persistence.jpa;

import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotEntity;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;

public interface ParkingSpotJpaRepository extends JpaRepository<ParkingSpotEntity, UUID> {

    /** The id breaks ties, so a limited list and the whole list agree on which spot comes first. */
    List<ParkingSpotEntity> findByOwnerUserIdOrderByCreatedAtDescIdDesc(UUID ownerUserId);

    List<ParkingSpotEntity> findByOwnerUserIdOrderByCreatedAtDescIdDesc(UUID ownerUserId, Pageable page);

    /** An owner's spots are few; the owner index or the one on {@code media_id} serves this. */
    Optional<ParkingSpotEntity> findFirstByOwnerUserIdAndMediaIdOrderByCreatedAtDescIdDesc(
            UUID ownerUserId, UUID mediaId);

    /** Once per create, while the photo's lock is held. Served by the partial index on {@code media_id}. */
    boolean existsByMediaIdAndStatusNot(UUID mediaId, ParkingSpotStatus status);

    /** Per-status spot count for the {@code parkio.parking.*.count} gauges (cheap COUNT). */
    long countByStatus(ParkingSpotStatus status);

    /**
     * Expiry candidates. The status filter is the scheduler's half of the "pending spots
     * never expire" rule — {@code PENDING_VALIDATION} / {@code PENDING_REVIEW} are absent
     * by construction, and the domain enforces the same rule on every other path.
     */
    @Query(value = """
            SELECT * FROM parking_spots
            WHERE status IN ('ACTIVE', 'VERIFIED', 'SUSPICIOUS')
              AND expires_at < :now
            ORDER BY expires_at
            LIMIT :batchSize
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<ParkingSpotEntity> findExpiredCandidates(
            @Param("now") Instant now,
            @Param("batchSize") int batchSize);

    /**
     * Re-claims one candidate of {@link #findExpiredCandidates} inside the per-spot transaction of
     * the expiry job. Empty once the spot has left the published states or is no longer past its
     * expiry, while another transaction holds the row, or for a row without a photo, which cannot
     * be loaded as a spot.
     */
    @Query(value = """
            SELECT * FROM parking_spots
            WHERE id = :id
              AND status IN ('ACTIVE', 'VERIFIED', 'SUSPICIOUS')
              AND expires_at < :now
              AND media_id IS NOT NULL
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    Optional<ParkingSpotEntity> lockExpiredCandidate(@Param("id") UUID id, @Param("now") Instant now);

    /**
     * Pending spots that are overdue or can no longer be published, claimed oldest first in
     * bounded lock-safe batches. The pending-status predicate matches the partial index
     * {@code idx_parking_spots_moderation_deadline}, so only pending rows are read.
     *
     * <p>Uses {@code moderation_deadline_at <= :now} to match
     * {@code ParkingSpot#isModerationOverdue} ({@code now >= deadline}), and
     * {@code created_at <= :unpublishableCreatedAtOrBefore} to match
     * {@code ParkingSpot#isPastPublishableAge}. The age branch has no lower bound and does not
     * depend on the stored deadline, so a row whose deadline an older release kept pushing
     * forward is still claimed once it is too old to publish.
     */
    @Query(value = """
            SELECT * FROM parking_spots
            WHERE status IN ('PENDING_VALIDATION', 'PENDING_REVIEW')
              AND (moderation_deadline_at <= :now
                   OR created_at <= :unpublishableCreatedAtOrBefore)
            ORDER BY created_at
            LIMIT :batchSize
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    List<ParkingSpotEntity> findModerationTimeoutCandidates(
            @Param("now") Instant now,
            @Param("unpublishableCreatedAtOrBefore") Instant unpublishableCreatedAtOrBefore,
            @Param("batchSize") int batchSize);

    /**
     * Re-claims one candidate of {@link #findModerationTimeoutCandidates} inside the per-spot
     * transaction of the moderation timeout job. Empty once the spot has left the pending
     * states or while another transaction holds the row.
     */
    @Query(value = """
            SELECT * FROM parking_spots
            WHERE id = :id
              AND status IN ('PENDING_VALIDATION', 'PENDING_REVIEW')
            FOR UPDATE SKIP LOCKED
            """, nativeQuery = true)
    Optional<ParkingSpotEntity> lockPendingModeration(@Param("id") UUID id);

    /**
     * The moderation review queue (#808): spots in {@code status} that carry a photo and were
     * submitted strictly after {@code createdAfter}, oldest submission first, bounded by
     * {@code page}. A row without a photo cannot be reviewed and cannot be loaded as a spot
     * either, so it is left out rather than failing the list.
     */
    List<ParkingSpotEntity> findByStatusAndMediaIdIsNotNullAndCreatedAtAfterOrderByCreatedAtAscIdAsc(
            ParkingSpotStatus status, Instant createdAfter, Pageable page);

    /**
     * Invariant counter for {@code parkio.parking.expired_before_approved.count}: spots that
     * reached a terminal expiry without ever having been published. Apart from spots their owner
     * withdrew, correct behaviour keeps this at zero — more means a spot's lifetime was consumed by
     * moderation.
     */
    long countByStatusAndActivatedAtIsNull(ParkingSpotStatus status);

    /** Oldest still-pending submission, for the moderation-backlog age gauge. */
    @Query("SELECT MIN(s.createdAt) FROM ParkingSpotEntity s WHERE s.status IN :statuses")
    Instant findOldestPendingCreatedAt(@Param("statuses") Collection<ParkingSpotStatus> statuses);

    /**
     * Spots in {@code statuses} submitted at or before {@code createdAtOrBefore}, for the
     * {@code parkio.parking.moderation.overdue.count} gauge (a plain COUNT, cached by
     * {@code ModerationLifecycleMetrics}).
     */
    long countByStatusInAndCreatedAtLessThanEqual(
            Collection<ParkingSpotStatus> statuses, Instant createdAtOrBefore);

    /**
     * PostGIS radius search, nearest first. Pre-filters by visibility for index
     * efficiency; the application layer still enforces visibility authoritatively.
     * Native query — only runs against PostGIS (production), never H2 tests.
     */
    @Query(value = """
            SELECT * FROM parking_spots
            WHERE (status IN ('ACTIVE', 'VERIFIED')
                   OR (:suspiciousListed AND status = 'SUSPICIOUS'
                       AND filled_report_count + CASE WHEN confidence_score > 0.8 THEN 0
                                                      WHEN confidence_score > 0.4 THEN 1
                                                      ELSE 2 END = 1))
              AND legal_status <> 'ILLEGAL_OR_RISKY'
              AND expires_at > now()
              AND ST_DWithin(location, ST_SetSRID(ST_MakePoint(:lng, :lat), 4326)::geography, :radiusMeters)
            ORDER BY location <-> ST_SetSRID(ST_MakePoint(:lng, :lat), 4326)::geography
            LIMIT :resultLimit
            """, nativeQuery = true)
    List<ParkingSpotEntity> findNearby(@Param("lat") double latitude,
                                       @Param("lng") double longitude,
                                       @Param("radiusMeters") double radiusMeters,
                                       @Param("resultLimit") int resultLimit,
                                       @Param("suspiciousListed") boolean suspiciousListed);

    /**
     * Aggregate-only count mirroring {@link #findNearby} visibility pre-filter
     * (no rows, no coordinates).
     */
    @Query(value = """
            SELECT count(*) FROM parking_spots
            WHERE (status IN ('ACTIVE', 'VERIFIED')
                   OR (:suspiciousListed AND status = 'SUSPICIOUS'
                       AND filled_report_count + CASE WHEN confidence_score > 0.8 THEN 0
                                                      WHEN confidence_score > 0.4 THEN 1
                                                      ELSE 2 END = 1))
              AND legal_status <> 'ILLEGAL_OR_RISKY'
              AND expires_at > now()
              AND ST_DWithin(location, ST_SetSRID(ST_MakePoint(:lng, :lat), 4326)::geography, :radiusMeters)
            """, nativeQuery = true)
    long countNearbyVisible(@Param("lat") double latitude,
                            @Param("lng") double longitude,
                            @Param("radiusMeters") double radiusMeters,
                            @Param("suspiciousListed") boolean suspiciousListed);

    /** Locks one spot for the current transaction, waiting for another holder. */
    @Query(value = "SELECT * FROM parking_spots WHERE id = :id FOR UPDATE", nativeQuery = true)
    Optional<ParkingSpotEntity> lockById(@Param("id") UUID id);

    /**
     * The owner's open spots (pending or published), and the owner's spots that turned FILLED at or
     * after {@code filledSince}, locked for the current transaction, oldest first.
     */
    @Query(value = """
            SELECT * FROM parking_spots
            WHERE owner_user_id = :ownerUserId
              AND (status IN ('PENDING_VALIDATION', 'PENDING_REVIEW', 'ACTIVE', 'VERIFIED', 'SUSPICIOUS')
                   OR (status = 'FILLED' AND updated_at >= :filledSince))
            ORDER BY created_at, id
            FOR UPDATE
            """, nativeQuery = true)
    List<ParkingSpotEntity> lockOpenOrRecentlyFilledByOwner(@Param("ownerUserId") UUID ownerUserId,
                                                            @Param("filledSince") Instant filledSince);

    /**
     * Which of {@code mediaIds} a spot uses, whatever its status except a failed review (its photo is
     * free again). Served by the partial index on {@code media_id}.
     */
    @Query(value = """
            SELECT DISTINCT CAST(media_id AS VARCHAR) FROM parking_spots
            WHERE media_id IN (:mediaIds)
              AND status <> 'REVIEW_FAILED'
            """, nativeQuery = true)
    List<String> findMediaIdsInUse(@Param("mediaIds") Collection<UUID> mediaIds);
}
