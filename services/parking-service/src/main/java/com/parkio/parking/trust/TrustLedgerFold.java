package com.parkio.parking.trust;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;

/**
 * Folds the ledger entries of one subject, domain and policy version into a snapshot, in canonical
 * order (evaluatedAt, then ledger entry id). It keeps what each evidence group contributes, so that
 * {@code trust-policy-v2} can let a spot's latest evidence replace its earlier ones (owner decision D-C2).
 */
public final class TrustLedgerFold {

    private final TrustEngine engine;
    private final Map<UUID, TrustGroupPrior> groups = new HashMap<>();
    private TrustSnapshot snapshot;

    public TrustLedgerFold(TrustEngine engine, TrustSnapshot initial) {
        this.engine = Objects.requireNonNull(engine, "engine");
        this.snapshot = Objects.requireNonNull(initial, "initial");
    }

    public TrustSnapshot snapshot() {
        return snapshot;
    }

    /** Applies the next evidence in canonical order and returns its evaluation. */
    public TrustEvaluation apply(TrustEvidence evidence, TrustEvaluationContext context) {
        TrustGroupPrior prior = groups.getOrDefault(evidence.evidenceGroupId(), TrustGroupPrior.NONE);
        TrustEvaluation evaluation = engine.evaluate(snapshot, evidence, context, prior);
        snapshot = evaluation.resultingSnapshot();
        groups.put(evidence.evidenceGroupId(), engine.groupAfter(prior, evidence, context.trustPolicyVersion()));
        return evaluation;
    }

    /** Applies the next ledger entry in canonical order. */
    public TrustEvaluation apply(TrustLedgerEntry entry) {
        return apply(entry.evidence(), contextOf(entry));
    }

    public static TrustEvaluationContext contextOf(TrustLedgerEntry entry) {
        return new TrustEvaluationContext(entry.evaluatedAt(), entry.trustPolicyVersion(), entry.snapshotSchemaVersion());
    }

    /** What a group contributes after these entries of it, given in canonical order. */
    public static TrustGroupPrior groupPrior(TrustEngine engine, List<TrustLedgerEntry> groupEntries) {
        TrustGroupPrior prior = TrustGroupPrior.NONE;
        for (TrustLedgerEntry entry : groupEntries) {
            prior = engine.groupAfter(prior, entry.evidence(), entry.trustPolicyVersion());
        }
        return prior;
    }
}
