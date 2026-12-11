package com.parkio.parking.trust;

import java.time.Instant;
import java.util.Objects;

/**
 * Deterministic result of applying one trust evidence item. The deltas are what the evidence itself
 * adds; under trust-policy-v2 {@code groupPrior} is what its spot contributed before, which the
 * evidence replaces (owner decision D-C2), so the resulting snapshot is the previous one minus the
 * prior plus the deltas.
 */
public record TrustEvaluation(
        TrustEvidence evidence,
        TrustSnapshot previousSnapshot,
        TrustSnapshot resultingSnapshot,
        int positiveEvidenceDelta,
        int negativeEvidenceDelta,
        Direction direction,
        String decisiveReason,
        String trustPolicyVersion,
        Instant evaluatedAt,
        TrustGroupPrior groupPrior) {

    /** An evaluation without a group prior: every trust-policy-v1 evaluation. */
    public TrustEvaluation(
            TrustEvidence evidence,
            TrustSnapshot previousSnapshot,
            TrustSnapshot resultingSnapshot,
            int positiveEvidenceDelta,
            int negativeEvidenceDelta,
            Direction direction,
            String decisiveReason,
            String trustPolicyVersion,
            Instant evaluatedAt) {
        this(evidence, previousSnapshot, resultingSnapshot, positiveEvidenceDelta, negativeEvidenceDelta,
                direction, decisiveReason, trustPolicyVersion, evaluatedAt, TrustGroupPrior.NONE);
    }

    public TrustEvaluation {
        groupPrior = groupPrior == null ? TrustGroupPrior.NONE : groupPrior;
        Objects.requireNonNull(evidence, "evidence");
        Objects.requireNonNull(previousSnapshot, "previousSnapshot");
        Objects.requireNonNull(resultingSnapshot, "resultingSnapshot");
        if (positiveEvidenceDelta < 0 || negativeEvidenceDelta < 0) {
            throw new IllegalArgumentException("evidence deltas cannot be negative");
        }
        Objects.requireNonNull(direction, "direction");
        Objects.requireNonNull(decisiveReason, "decisiveReason");
        Objects.requireNonNull(trustPolicyVersion, "trustPolicyVersion");
        Objects.requireNonNull(evaluatedAt, "evaluatedAt");
    }

    public enum Direction {
        POSITIVE,
        NEUTRAL,
        NEGATIVE
    }
}

