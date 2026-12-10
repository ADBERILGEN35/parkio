package com.parkio.gamification.application.port;

import com.parkio.gamification.domain.TrustAdjustment;
import java.util.Optional;
import java.util.UUID;

/** Persistence port for the trust ledger ({@link TrustAdjustment}). */
public interface TrustAdjustmentRepository {

    TrustAdjustment save(TrustAdjustment adjustment);

    boolean existsByIdempotencyKey(String idempotencyKey);

    Optional<TrustAdjustment> findByIdempotencyKey(String idempotencyKey);

    /** The user's original (not refund) entry of this rule recorded for the case, if any. */
    Optional<TrustAdjustment> findOriginalForCase(UUID userId, UUID caseId, String ruleKey);

    /** Whether an entry already gives back {@code adjustmentId}. */
    boolean isReversed(UUID adjustmentId);

    /** Whether any entry was caused by the event (a refund marks the event it handled). */
    boolean existsByRelatedEventId(UUID eventId);
}
