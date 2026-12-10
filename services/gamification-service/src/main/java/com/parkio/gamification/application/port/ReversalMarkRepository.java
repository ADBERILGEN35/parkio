package com.parkio.gamification.application.port;

import java.time.Instant;
import java.util.Optional;
import java.util.UUID;

/**
 * Durable marks that make a reversal independent of the order in which it and the change it
 * reverses are consumed: an accepted appeal of a case, and an undo that came before its claim.
 */
public interface ReversalMarkRepository {

    /**
     * When the trust ledger started: recorded by the migration itself (V21, same run as V20). A
     * case decided before it may have cost the user without a ledger record.
     */
    Optional<Instant> ledgerStartedAt();

    /** Records that the appeal of {@code caseId} was accepted; a repeat for the case is a no-op. */
    void recordAppealReversal(UUID caseId, UUID userId, String targetType, UUID spotId, UUID reversalEventId,
                              Instant now);

    boolean appealReversedForCase(UUID caseId);

    /** Whether an accepted appeal covers the rejection of {@code spotId} that cost {@code ownerId}. */
    boolean appealReversedForSpot(UUID spotId, UUID ownerId);

    /** Whether this undo event already left a mark. */
    boolean claimUndoRecorded(UUID undoEventId);

    /** Records an undo whose claim was not handled yet. */
    void recordPendingClaimUndo(UUID undoEventId, UUID spotId, UUID claimerId, UUID ownerId, Instant claimedAt,
                                Instant now);

    /** Whether a pending undo already cancelled this claim event. */
    boolean claimCancelledByUndo(UUID claimEventId);

    /**
     * Marks a pending undo of this claim (same spot and claimer, claimed at {@code claimedAt} when
     * both sides know it) as consumed by {@code claimEventId}; returns whether one was found.
     */
    boolean cancelClaimByPendingUndo(UUID spotId, UUID claimerId, Instant claimedAt, UUID claimEventId);
}
