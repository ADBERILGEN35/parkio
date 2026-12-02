package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpot;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link ParkingSpot}. */
public interface ParkingSpotRepository {

    ParkingSpot save(ParkingSpot spot);

    Optional<ParkingSpot> findById(UUID id);

    List<ParkingSpot> findByOwnerUserId(UUID ownerUserId);

    List<ParkingSpot> findExpiredCandidates(Instant now, int batchSize);

    /**
     * Spots still awaiting a moderation verdict whose deadline has elapsed
     * ({@code moderationDeadlineAt <= now}) or that can no longer be published
     * ({@code createdAt <= unpublishableCreatedAtOrBefore}, see
     * {@code ModerationPolicy#unpublishableCreatedAtOrBefore}), oldest submission first, at
     * most {@code batchSize}, locked for the bounded-retry / terminal-failure job. There is no
     * lower age bound. Never returns published or terminal spots.
     */
    List<ParkingSpot> findModerationTimeoutCandidates(
            Instant now, Instant unpublishableCreatedAtOrBefore, int batchSize);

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
}
