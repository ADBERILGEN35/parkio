package com.parkio.parking.application.port;

import com.parkio.parking.domain.ParkingSpotStatus;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/**
 * Reads what the one-time re-emissions of {@code ParkingSpotReviewFailed} need: the spots now in
 * {@link ParkingSpotStatus#REVIEW_FAILED} and the transition that put each one there (#814), the
 * spots the erasure sentinel owns and the history row that recorded each one's end (#841), and
 * whether a re-emitted event is already in the outbox.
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

    /**
     * The spots the erasure sentinel owns, in a closed status, by id, after {@code afterId}
     * ({@code null} for the first page): every spot of an erased owner (#841).
     */
    List<UUID> findErasedOwnerSpotsAfter(UUID afterId, int limit);

    /**
     * Locks the spot's row for the current transaction if the sentinel still owns it and it is still
     * closed.
     */
    boolean lockIfStillErasedOwnerSpot(UUID spotId);

    /**
     * The status-history row that recorded the end of an erased owner's spot: its
     * {@code OWNER_ERASED} row when the erasure ended it, otherwise the latest row that moved it into
     * its current (closed) status. Empty when it has neither, or the row has no previous status.
     */
    Optional<SpotEnd> findErasedOwnerSpotEnd(UUID spotId);

    /** How a spot reached {@code REVIEW_FAILED}, as its status history recorded it. */
    record ReviewFailure(ParkingSpotStatus previousStatus, String reason, Instant failedAt) {
    }

    /** How an erased owner's spot ended, as its status history recorded it (never the erasure time). */
    record SpotEnd(ParkingSpotStatus previousStatus, Instant endedAt) {
    }
}
