package com.parkio.gamification.application.port;

import com.parkio.gamification.domain.PointDirection;
import com.parkio.gamification.domain.PointSourceType;
import com.parkio.gamification.domain.PointTransaction;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for {@link PointTransaction} (the point ledger). */
public interface PointTransactionRepository {

    PointTransaction save(PointTransaction transaction);

    boolean existsByIdempotencyKey(String idempotencyKey);

    /** Whether the user's ledger already holds a change of this source type for the spot. */
    boolean existsForSpot(UUID userId, UUID spotId, PointSourceType sourceType);

    List<PointTransaction> findRecentByUserId(UUID userId, int limit);

    /**
     * The user's original (not refund) entries of this source type and direction for the spot that
     * no refund gives back yet, newest first.
     */
    List<PointTransaction> findUnreversedForSpot(UUID userId, UUID spotId, PointSourceType sourceType,
                                                 PointDirection direction);

    /** The user's original (not refund) deductions recorded for the case that no refund gives back yet. */
    List<PointTransaction> findUnreversedDeductionsForCase(UUID userId, UUID caseId);

    /** Whether a refund entry was caused by the event. */
    boolean existsRefundCausedBy(UUID eventId);
}
