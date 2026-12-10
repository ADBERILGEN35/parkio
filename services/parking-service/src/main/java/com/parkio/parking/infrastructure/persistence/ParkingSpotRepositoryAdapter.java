package com.parkio.parking.infrastructure.persistence;

import com.parkio.parking.application.SpotRuleSettings;
import com.parkio.parking.application.port.ParkingSpotRepository;
import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.infrastructure.persistence.entity.ParkingSpotEntity;
import com.parkio.parking.infrastructure.persistence.jpa.ParkingSpotJpaRepository;
import com.parkio.parking.infrastructure.persistence.mapper.ParkingPersistenceMapper;
import java.time.Instant;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.springframework.data.domain.PageRequest;
import org.springframework.jdbc.core.ConnectionCallback;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** Adapts the {@link ParkingSpotRepository} port to Spring Data JPA + PostGIS. */
@Component
public class ParkingSpotRepositoryAdapter implements ParkingSpotRepository {

    /** Advisory lock class of the per-photo create lock; the owner fence uses another class. */
    static final int MEDIA_LOCK_CLASS = 0x504B4D31; // "PKM1"

    private final ParkingSpotJpaRepository jpa;
    private final JdbcTemplate jdbc;
    private final boolean postgresql;
    /** Whether a SUSPICIOUS spot with one negative report is listed (the report rule's kill switch is off). */
    private final boolean suspiciousListed;

    public ParkingSpotRepositoryAdapter(ParkingSpotJpaRepository jpa, JdbcTemplate jdbc, SpotRuleSettings rules) {
        this.jpa = jpa;
        this.jdbc = jdbc;
        this.suspiciousListed = !rules.singleReportHides();
        this.postgresql = Boolean.TRUE.equals(jdbc.execute((ConnectionCallback<Boolean>)
                connection -> "PostgreSQL".equals(connection.getMetaData().getDatabaseProductName())));
    }

    @Override
    public ParkingSpot save(ParkingSpot spot) {
        return ParkingPersistenceMapper.toDomain(jpa.save(ParkingPersistenceMapper.toEntity(spot)));
    }

    @Override
    public Optional<ParkingSpot> findById(UUID id) {
        return jpa.findById(id).map(ParkingPersistenceMapper::toDomain);
    }

    @Override
    public List<ParkingSpot> findByOwnerUserId(UUID ownerUserId) {
        return jpa.findByOwnerUserIdOrderByCreatedAtDescIdDesc(ownerUserId).stream()
                .map(ParkingPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<ParkingSpot> findNewestByOwnerUserId(UUID ownerUserId, int limit) {
        return jpa.findByOwnerUserIdOrderByCreatedAtDescIdDesc(ownerUserId, PageRequest.of(0, limit)).stream()
                .map(ParkingPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public Optional<ParkingSpot> findByOwnerUserIdAndMediaId(UUID ownerUserId, UUID mediaId) {
        return jpa.findFirstByOwnerUserIdAndMediaIdOrderByCreatedAtDescIdDesc(ownerUserId, mediaId)
                .map(ParkingPersistenceMapper::toDomain);
    }

    @Override
    public boolean existsByMediaIdAndStatusNot(UUID mediaId, ParkingSpotStatus status) {
        return jpa.existsByMediaIdAndStatusNot(mediaId, status);
    }

    @Override
    public void lockMediaForSpotCreation(UUID mediaId) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException(
                    "The per-photo create lock is transaction-scoped; call it inside a transaction");
        }
        // A hash collision only makes two unrelated creates take turns. H2 has no advisory locks.
        if (postgresql) {
            jdbc.queryForList("SELECT pg_advisory_xact_lock(?, ?)", MEDIA_LOCK_CLASS, mediaId.hashCode());
        }
    }

    @Override
    public List<UUID> findExpiredCandidateIds(Instant now, int batchSize) {
        // Ids only: one row the domain cannot load must not fail the whole selection.
        return jpa.findExpiredCandidates(now, batchSize).stream()
                .map(ParkingSpotEntity::getId)
                .toList();
    }

    @Override
    public Optional<ParkingSpot> claimExpiredCandidate(UUID id, Instant now) {
        return jpa.lockExpiredCandidate(id, now).map(ParkingPersistenceMapper::toDomain);
    }

    @Override
    public List<UUID> findModerationTimeoutCandidateIds(
            Instant now, Instant unpublishableCreatedAtOrBefore, int batchSize) {
        // Ids only: one row the domain cannot load must not fail the whole selection.
        return jpa.findModerationTimeoutCandidates(now, unpublishableCreatedAtOrBefore, batchSize).stream()
                .map(ParkingSpotEntity::getId)
                .toList();
    }

    @Override
    public Optional<ParkingSpot> claimPendingModeration(UUID id) {
        return jpa.lockPendingModeration(id).map(ParkingPersistenceMapper::toDomain);
    }

    @Override
    public List<ParkingSpot> findAwaitingReview(Instant createdAfter, int limit) {
        return jpa.findByStatusAndMediaIdIsNotNullAndCreatedAtAfterOrderByCreatedAtAscIdAsc(
                        ParkingSpotStatus.PENDING_REVIEW, createdAfter, PageRequest.of(0, limit)).stream()
                .map(ParkingPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public List<ParkingSpot> findNearby(double latitude, double longitude, double radiusMeters, int limit) {
        return jpa.findNearby(latitude, longitude, radiusMeters, limit, suspiciousListed).stream()
                .map(ParkingPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public long countNearbyVisible(double latitude, double longitude, double radiusMeters) {
        return jpa.countNearbyVisible(latitude, longitude, radiusMeters, suspiciousListed);
    }

    @Override
    public Optional<ParkingSpot> lockById(UUID id) {
        return jpa.lockById(id).map(ParkingPersistenceMapper::toDomain);
    }

    @Override
    public List<ParkingSpot> lockOpenOrRecentlyFilledByOwner(UUID ownerUserId, Instant filledSince) {
        return jpa.lockOpenOrRecentlyFilledByOwner(ownerUserId, filledSince).stream()
                .map(ParkingPersistenceMapper::toDomain)
                .toList();
    }

    @Override
    public Set<UUID> findMediaIdsInUse(Collection<UUID> mediaIds) {
        if (mediaIds.isEmpty()) {
            return Set.of();
        }
        // Read as text: the drivers return a native UUID column as different Java types.
        Set<UUID> inUse = new LinkedHashSet<>();
        jpa.findMediaIdsInUse(mediaIds).forEach(id -> inUse.add(UUID.fromString(id)));
        return inUse;
    }
}
