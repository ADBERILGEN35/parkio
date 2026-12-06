package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpotStatus;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Reads what the one-time re-emission of {@code ParkingSpotReviewFailed} needs (#814): the
 * spots now in {@link ParkingSpotStatus#REVIEW_FAILED}, the transition that put each one there,
 * and whether its re-emitted event is already in the outbox.
 */
public interface ReviewFailureReemissionSource {

    /**
     * {@code REVIEW_FAILED} spots whose owner was not erased, by id, after {@code afterId}
     * ({@code null} for the first page).
     */
    List<UUID> findReviewFailedSpotsAfter(UUID afterId, int limit);

    /**
     * Locks the spot's row for the current transaction if it is still {@code REVIEW_FAILED} and
     * its owner was not erased. An erasure that runs meanwhile then waits for this transaction,
     * or this one sees the erased owner and skips the spot.
     */
    boolean lockIfStillEligible(UUID spotId);

    /** The latest status-history row that moved the spot to {@code REVIEW_FAILED}, if it has one. */
    Optional<ReviewFailure> findLatestReviewFailure(UUID spotId);

    /** Whether the outbox already holds an event with this id. */
    boolean isInOutbox(UUID eventId);

    /** {@code REVIEW_FAILED} spots whose owner was erased; they are not re-emitted. */
    long countReviewFailedSpotsOfErasedOwners();

    /** RED skeleton (#841). */
    List<UUID> findErasedOwnerSpotsAfter(UUID afterId, int limit);

    /** RED skeleton (#841). */
    boolean lockIfStillErasedOwnerSpot(UUID spotId);

    /** RED skeleton (#841). */
    Optional<SpotEnd> findErasedOwnerSpotEnd(UUID spotId);

    /** How a spot reached {@code REVIEW_FAILED}, as its status history recorded it. */
    record ReviewFailure(ParkingSpotStatus previousStatus, String reason, Instant failedAt) {
    }

    /** RED skeleton (#841). */
    record SpotEnd(ParkingSpotStatus previousStatus, Instant endedAt) {
    }
}
