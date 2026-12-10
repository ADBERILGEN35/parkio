package com.parkio.gamification.domain;

import java.time.Instant;
import java.util.Objects;
import java.util.UUID;

/**
 * One trust change in the trust ledger: the rule that caused it and the delta actually applied
 * after clamping to 0..100 (0 when the clamp absorbed it). {@code idempotencyKey} makes the same
 * logical change a no-op the second time. A refund is a new entry with the rule key of the entry
 * it gives back, the opposite delta and {@code reversesAdjustmentId} naming that entry.
 */
public record TrustAdjustment(
        UUID id,
        UUID userId,
        String idempotencyKey,
        String ruleKey,
        int deltaApplied,
        UUID relatedEventId,
        UUID relatedCaseId,
        UUID relatedSpotId,
        UUID reversesAdjustmentId,
        Instant createdAt) {

    public TrustAdjustment {
        Objects.requireNonNull(id, "id");
        Objects.requireNonNull(userId, "userId");
        Objects.requireNonNull(idempotencyKey, "idempotencyKey");
        Objects.requireNonNull(ruleKey, "ruleKey");
        Objects.requireNonNull(createdAt, "createdAt");
    }

    public boolean isRefund() {
        return reversesAdjustmentId != null;
    }
}
