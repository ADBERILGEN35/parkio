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

    /** A withdrawn photo whose objects and row are still to be removed. */
    record Withdrawn(UUID mediaId, UUID ownerUserId, String objectKey, String smallObjectKey,
                     Instant withdrawnAt) {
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

    /** Up to {@code limit} withdrawn photos, oldest withdrawal first, after {@code after} (null: from the start). */
    List<Withdrawn> withdrawn(Withdrawn after, int limit);

    /**
     * Makes a withdrawn photo ready again. Inside the caller's transaction, after the owner's fence.
     * Fails with a data integrity error when the owner stored the same photo again meanwhile.
     */
    boolean restore(UUID mediaId, Instant now);

    /** Leaves a withdrawn photo deleted, with its objects, and outside the clean-up for good. */
    void keepWithdrawn(UUID mediaId);

    /** Deletes a withdrawn photo's row and its validation rows, once its objects are gone. */
    boolean removeRow(UUID mediaId);
}
