package com.parkio.media.application.port;

import java.time.Instant;
import java.util.List;
import java.util.UUID;

/**
 * The rows of the unattached-photo clean-up. A photo is "withdrawn" when the clean-up soft-deleted it
 * (no longer served, a spot can no longer take it) but has not yet removed its objects and row.
 */
public interface UnattachedMediaStore {

    /** A ready photo no spot is known to use, last attached or released before the cut-off. */
    record Candidate(UUID mediaId, UUID ownerUserId, Instant createdAt) {
    }

    /** A ready photo whose spot parking-service deleted, and that no other spot is known to use. */
    record OfDeletedSpot(UUID mediaId, UUID ownerUserId, Instant spotDeletedAt) {
    }

    /**
     * A withdrawn photo whose objects and row are still to be removed. {@code removalStarted}: the
     * clean-up began deleting its objects, so the row is only ever removed from then on.
     */
    record Withdrawn(UUID mediaId, UUID ownerUserId, String objectKey, String smallObjectKey,
                     Instant withdrawnAt, boolean removalStarted) {
    }

    /**
     * Up to {@code limit} candidates created before {@code cutoff} (and not released after it), oldest
     * first, after {@code after} (null: from the start). A plain read, no lock.
     */
    List<Candidate> candidates(Instant cutoff, Candidate after, int limit);

    /**
     * Withdraws the photo if it is still a candidate for {@code cutoff}. Inside the caller's
     * transaction, after the owner's fence. False when it no longer is (attached meanwhile, deleted).
     */
    boolean withdraw(UUID mediaId, Instant cutoff, Instant now);

    /** Up to {@code limit} photos of deleted spots, longest deleted first, after {@code after} (null: from the start). */
    List<OfDeletedSpot> ofDeletedSpots(OfDeletedSpot after, int limit);

    /** {@link #withdraw} for a photo of a deleted spot, whatever its age. False when it no longer is one. */
    boolean withdrawOfDeletedSpot(UUID mediaId, Instant now);

    /** Another spot uses the photo of a deleted spot: it is no longer handed to the clean-up for that. */
    void keepAfterDeletedSpot(UUID mediaId);

    /**
     * Up to {@code limit} photos withdrawn before {@code withdrawnBefore}, oldest withdrawal first, after
     * {@code after} (null: from the start).
     *
     * @param ofDeletedSpotsOnly leave out the photos withdrawn because they never became a spot
     */
    List<Withdrawn> withdrawn(Instant withdrawnBefore, boolean ofDeletedSpotsOnly, Withdrawn after, int limit);

    /**
     * Records that the objects of a withdrawn photo are about to be deleted. Inside the caller's
     * transaction, after the owner's fence. False when the row is no longer withdrawn.
     */
    boolean markRemovalStarted(UUID mediaId, Instant now);

    /**
     * Makes a withdrawn photo ready again, unless its removal started. Inside the caller's transaction,
     * after the owner's fence. Fails with a data integrity error when the owner stored the same photo
     * again meanwhile.
     */
    boolean restore(UUID mediaId, Instant now);

    /** Leaves a withdrawn photo deleted, with its objects, and outside the clean-up for good. */
    void keepWithdrawn(UUID mediaId);

    /**
     * Deletes a withdrawn photo's row, its validation rows and the record of its small copy's write,
     * once its objects are gone.
     */
    boolean removeRow(UUID mediaId);
}
