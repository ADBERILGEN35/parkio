package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpot;
import com.parkio.parking.domain.ParkingSpotStatus;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;

/** Persistence port for {@link ParkingSpot}. */
public interface ParkingSpotRepository {

    ParkingSpot save(ParkingSpot spot);

    Optional<ParkingSpot> findById(UUID id);

    List<ParkingSpot> findByOwnerUserId(UUID ownerUserId);

    /** The owner's newest spots, at most {@code limit} of them. */
    List<ParkingSpot> findNewestByOwnerUserId(UUID ownerUserId, int limit);

    /**
     * The owner's newest spot made from the photo {@code mediaId}. A photo is checked against its
     * owner before a spot may use it, so no other owner's spot carries it.
     */
    Optional<ParkingSpot> findByOwnerUserIdAndMediaId(UUID ownerUserId, UUID mediaId);

    /** Whether a spot, of any owner, was made from the photo {@code mediaId} and is not in {@code status}. */
    boolean existsByMediaIdAndStatusNot(UUID mediaId, ParkingSpotStatus status);

    /**
     * Makes every other transaction that calls this for the same photo wait until the calling
     * transaction ends, so a lookup made after this call sees each spot created from the photo
     * before it. Must be called inside a transaction.
     */
    void lockMediaForSpotCreation(UUID mediaId);

    /**
     * Ids of published spots ({@code ACTIVE}, {@code VERIFIED}, {@code SUSPICIOUS}) whose expiry
     * is before {@code now}, earliest expiry first, at most {@code batchSize}, for the expiry job.
     * Rows another transaction holds are skipped. Never returns pending or terminal spots. Only
     * ids are returned, so a row that cannot be loaded as a spot does not fail the selection; the
     * job claims each one with {@link #claimExpiredCandidate}.
     */
    List<UUID> findExpiredCandidateIds(Instant now, int batchSize);

    /**
     * Locks the spot for the current transaction if it is still published and past its expiry at
     * {@code now}. Empty once it has left those states, while another transaction holds it
     * ({@code SKIP LOCKED}), or when it has no photo and so cannot be loaded.
     */
    Optional<ParkingSpot> claimExpiredCandidate(UUID id, Instant now);

    /**
     * Ids of spots still awaiting a moderation verdict whose deadline has elapsed
     * ({@code moderationDeadlineAt <= now}) or that can no longer be published
     * ({@code createdAt <= unpublishableCreatedAtOrBefore}, see
     * {@code ModerationPolicy#unpublishableCreatedAtOrBefore}), oldest submission first, at
     * most {@code batchSize}, for the bounded-retry / terminal-failure job. There is no lower
     * age bound. Rows another transaction holds are skipped. Never returns published or
     * terminal spots. Only ids are returned, so a row that cannot be loaded as a spot does
     * not fail the selection; the job claims each one with {@link #claimPendingModeration}.
     */
    List<UUID> findModerationTimeoutCandidateIds(
            Instant now, Instant unpublishableCreatedAtOrBefore, int batchSize);

    /**
     * Locks the spot for the current transaction if it is still awaiting a moderation verdict.
     * Empty when the spot has left the pending states or another transaction holds it
     * ({@code SKIP LOCKED}), so callers re-check the spot under the lock.
     */
    Optional<ParkingSpot> claimPendingModeration(UUID id);

    /**
     * Spots waiting for a human review decision ({@code PENDING_REVIEW}) that carry a photo
     * and were submitted strictly after {@code createdAfter}, oldest submission first, at most
     * {@code limit}: the moderation review queue (#808). Callers pass
     * {@code ModerationPolicy#unpublishableCreatedAtOrBefore}, so spots no decision could
     * publish any more never crowd out the ones that still can be. Read-only and lock-free;
     * the decision reaches the spot later, through the moderation event path.
     */
    List<ParkingSpot> findAwaitingReview(Instant createdAfter, int limit);

    /**
     * Candidate spots within {@code radiusMeters} of the point, nearest first. The
     * production adapter pre-filters by status/expiry via PostGIS; the application
     * layer still enforces visibility as the authoritative rule.
     */
    List<ParkingSpot> findNearby(double latitude, double longitude, double radiusMeters, int limit);

    /**
     * Count of community spots that match authenticated nearby pre-filter semantics
     * (ACTIVE/VERIFIED, not illegal/risky, not expired) inside {@code radiusMeters}.
     * Aggregate only — never returns rows.
     */
    long countNearbyVisible(double latitude, double longitude, double radiusMeters);

    /** Locks the spot for the current transaction, waiting while another transaction holds it. */
    Optional<ParkingSpot> lockById(UUID id);

    /**
     * Locks the owner's open spots (pending or published) and the owner's spots that turned FILLED at
     * or after {@code filledSince}, oldest first, for the current transaction.
     */
    List<ParkingSpot> lockOpenOrRecentlyFilledByOwner(UUID ownerUserId, Instant filledSince);

    /**
     * Which of {@code mediaIds} a spot uses: any spot whose status is not {@code REVIEW_FAILED} (a failed
     * review frees its photo).
     */
    Set<UUID> findMediaIdsInUse(Collection<UUID> mediaIds);
}
