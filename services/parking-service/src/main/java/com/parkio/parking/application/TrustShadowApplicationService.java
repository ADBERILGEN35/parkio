package com.parkio.parking.application;

import com.parkio.parking.application.port.TrustLedgerPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.port.TrustSnapshotReadPort;
import com.parkio.parking.application.port.TrustSnapshotWritePort;
import com.parkio.parking.application.trust.TrustShadowFailureStage;
import com.parkio.parking.application.trust.TrustShadowPolicy;
import com.parkio.parking.application.trust.TrustShadowProcessingResult;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import com.parkio.parking.trust.TrustEngine;
import com.parkio.parking.trust.TrustEvaluation;
import com.parkio.parking.trust.TrustEvaluationContext;
import com.parkio.parking.trust.TrustEvidence;
import com.parkio.parking.trust.TrustGroupPrior;
import com.parkio.parking.trust.TrustLedgerEntry;
import com.parkio.parking.trust.TrustLedgerFold;
import com.parkio.parking.trust.TrustPolicyConfig;
import com.parkio.parking.trust.TrustReplayer;
import com.parkio.parking.trust.TrustSnapshot;
import com.parkio.parking.trust.TrustSnapshotSchemaVersion;
import com.parkio.parking.trust.ValidatedTrustEvidenceFactory;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;

@Service
public class TrustShadowApplicationService {

    private final TrustLedgerPort ledger;
    private final TrustSnapshotWritePort snapshotWrites;
    private final TrustShadowObserverPort observer;
    private final Clock clock;
    private final String policyVersion;
    private final TrustEngine engine = new TrustEngine();
    private final TrustReplayer replayer = new TrustReplayer();

    @Autowired
    public TrustShadowApplicationService(
            TrustLedgerPort ledger,
            TrustSnapshotReadPort snapshots,
            TrustSnapshotWritePort snapshotWrites,
            TrustShadowObserverPort observer,
            Clock clock,
            TrustShadowPolicy policy) {
        this.ledger = Objects.requireNonNull(ledger, "ledger");
        Objects.requireNonNull(snapshots, "snapshots");
        this.snapshotWrites = Objects.requireNonNull(snapshotWrites, "snapshotWrites");
        this.observer = Objects.requireNonNull(observer, "observer");
        this.clock = Objects.requireNonNull(clock, "clock");
        this.policyVersion = Objects.requireNonNull(policy, "policy").version();
    }

    /** Under trust-policy-v1, the setting's default. */
    public TrustShadowApplicationService(
            TrustLedgerPort ledger,
            TrustSnapshotReadPort snapshots,
            TrustSnapshotWritePort snapshotWrites,
            TrustShadowObserverPort observer,
            Clock clock) {
        this(ledger, snapshots, snapshotWrites, observer, clock, new TrustShadowPolicy(TrustPolicyConfig.POLICY_VERSION));
    }

    public TrustShadowProcessingResult process(ValidatedOutcomeForTrust candidate) {
        Objects.requireNonNull(candidate, "candidate");
        observer.recordOutcomeReceived();
        long started = System.nanoTime();
        TrustEvidence evidence = null;
        try {
            evidence = ValidatedTrustEvidenceFactory.reporterEvidence(
                    candidate.outcomeRecord(), candidate.reporterUserId(), policyVersion);
            observer.recordEvidenceProduced(evidence);
            if (evidence.eligibility() != TrustEvidence.Eligibility.ELIGIBLE) {
                observer.recordEvidenceSkipped(evidence);
                return TrustShadowProcessingResult.skipped(candidate.outcomeRecord().recordId());
            }
            TrustEvidence accepted = evidence;
            TrustEvaluationContext context = new TrustEvaluationContext(
                    candidate.outcomeRecord().evaluatedAt(),
                    policyVersion,
                    TrustSnapshotSchemaVersion.V1);
            UUID ledgerEntryId = deterministicId("trust-ledger|" + accepted.evidenceId());
            // The subject's snapshot row is locked before anything is read, so no other update of the
            // subject lands between this read and this write (PKDB-07). Without a row yet there is
            // nothing to lock: two first updates then both insert one, and the second fails with
            // SNAPSHOT_CONFLICT and runs again.
            Optional<TrustSnapshot> locked = snapshotWrites.lock(accepted.subject(), accepted.domain());
            Update update = followsEveryRow(locked, accepted, context)
                    ? fromLockedSnapshot(locked.orElseThrow(), accepted, context)
                    : refold(locked, accepted, context, ledgerEntryId);
            TrustEvaluation evaluation = update.evaluation();
            TrustLedgerEntry entry = new TrustLedgerEntry(
                    ledgerEntryId,
                    deterministicId("trust-evaluation|" + accepted.evidenceId()),
                    accepted.subject(),
                    accepted.domain(),
                    policyVersion,
                    TrustSnapshotSchemaVersion.V1,
                    accepted.attributionMappingVersion(),
                    accepted.sourceOutcomeRecordId(),
                    accepted.evidenceId(),
                    accepted.evidenceGroupId(),
                    accepted.evidenceType(),
                    accepted.contributionRole(),
                    accepted.attributionQuality(),
                    accepted.eligibility(),
                    evaluation.direction(),
                    evaluation.resultingSnapshot().level(),
                    evaluation.evaluatedAt(),
                    clock.instant(),
                    accepted,
                    evaluation.previousSnapshot(),
                    evaluation);
            ledger.append(entry);
            snapshotWrites.upsert(update.next());
            Duration duration = Duration.ofNanos(System.nanoTime() - started);
            observer.recordUpdateSuccess(evaluation, duration);
            var replay = replayer.replay(entry);
            if (replay.identical()) {
                observer.recordReplaySuccess(replay);
            } else {
                observer.recordReplayMismatch(replay);
            }
            return TrustShadowProcessingResult.appended(candidate.outcomeRecord().recordId());
        } catch (DuplicateTrustLedgerEntryException ex) {
            if (evidence != null) {
                observer.recordUpdateDuplicate(evidence);
            }
            return TrustShadowProcessingResult.duplicate(candidate.outcomeRecord().recordId());
        } catch (TrustShadowProjectionConflictException ex) {
            if (evidence != null) {
                observer.recordUpdateFailure(TrustShadowFailureStage.SNAPSHOT_CONFLICT, evidence);
            }
            return TrustShadowProcessingResult.failed(candidate.outcomeRecord().recordId(), TrustShadowFailureStage.SNAPSHOT_CONFLICT);
        } catch (RuntimeException ex) {
            TrustShadowFailureStage stage = classifyFailure(ex);
            if (evidence != null) {
                observer.recordUpdateFailure(stage, evidence);
            } else {
                observer.recordReplayFailure();
            }
            return TrustShadowProcessingResult.failed(candidate.outcomeRecord().recordId(), stage);
        }
    }

    /** The evaluation of the incoming evidence and the snapshot to store after it. */
    private record Update(TrustEvaluation evaluation, TrustSnapshot next) {}

    /**
     * Whether the update can start from the locked snapshot (the normal case, as outcomes are claimed in the
     * order they were stored): the snapshot is of this policy version, no ledger row of that version is later
     * than it, and the evidence is. Anything else refolds the ledger. The snapshot may be later than the
     * newest ledger row, or have none left: the outcome retention deletes the rows and keeps the snapshot.
     */
    private boolean followsEveryRow(
            Optional<TrustSnapshot> locked, TrustEvidence evidence, TrustEvaluationContext context) {
        if (locked.isEmpty() || !locked.get().trustPolicyVersion().equals(policyVersion)) {
            return false;
        }
        Instant last = locked.get().lastEvaluatedAt();
        return context.evaluatedAt().isAfter(last)
                && ledger.latestEvaluatedAt(evidence.subject(), evidence.domain(), policyVersion)
                        .filter(latest -> latest.isAfter(last))
                        .isEmpty();
    }

    /** No read of the subject's ledger; under trust-policy-v2 only the rows of the evidence's spot. */
    private Update fromLockedSnapshot(TrustSnapshot locked, TrustEvidence evidence, TrustEvaluationContext context) {
        TrustGroupPrior prior = TrustPolicyConfig.POLICY_VERSION_V2.equals(policyVersion)
                ? TrustLedgerFold.groupPrior(engine, ledger.findByGroup(
                                evidence.subject(), evidence.domain(), policyVersion, evidence.evidenceGroupId())
                        .stream()
                        .sorted(TrustShadowApplicationService::compareEntries)
                        .toList())
                : TrustGroupPrior.NONE;
        TrustEvaluation evaluation = engine.evaluate(locked, evidence, context, prior);
        return new Update(evaluation, evaluation.resultingSnapshot());
    }

    /**
     * Out-of-order evidence, a snapshot of another policy version, or none: one read of the version's
     * rows, folded in canonical order. The rows before the evidence give its previous snapshot; the fold
     * then goes on through the evidence and the rows after it, so concurrent distinct evidence persisted
     * in either order ends in the snapshot a replay of the ledger gives.
     *
     * <p>The fold starts from what the rows the outcome retention deleted had added up to
     * ({@link #ofDeletedRows}).
     */
    private Update refold(
            Optional<TrustSnapshot> locked, TrustEvidence evidence, TrustEvaluationContext context, UUID ledgerEntryId) {
        List<TrustLedgerEntry> rows = ledger.findBySubject(evidence.subject(), evidence.domain(), policyVersion)
                .stream()
                .sorted(TrustShadowApplicationService::compareEntries)
                .toList();
        List<TrustLedgerEntry> before = rows.stream()
                .filter(entry -> compareCanonical(entry, context.evaluatedAt(), ledgerEntryId) < 0)
                .toList();
        List<TrustLedgerEntry> after = rows.stream()
                .filter(entry -> compareCanonical(entry, context.evaluatedAt(), ledgerEntryId) > 0)
                .toList();
        TrustEvaluationContext initialContext = before.isEmpty() ? context : TrustLedgerFold.contextOf(before.get(0));
        TrustSnapshot initial = engine.initialSnapshot(evidence.subject(), evidence.domain(), initialContext);
        TrustLedgerFold fold = new TrustLedgerFold(engine, ofDeletedRows(locked, rows, initial, initialContext));
        before.forEach(fold::apply);
        TrustEvaluation evaluation = fold.apply(evidence, context);
        after.forEach(fold::apply);
        return new Update(evaluation, endingNoEarlierThan(locked, fold.snapshot()));
    }

    /**
     * What the rows that are no longer in the ledger had added up to, as a snapshot at the time of
     * {@code context}; {@code initial} when none is missing. The retention deletes a spot at a time, so a
     * reporter's missing rows can lie anywhere between the ones that are left. The masses and the count of a
     * snapshot are sums over the reporter's spots, and a spot's rows go together: what the locked snapshot has
     * beyond the rows that are left is therefore exactly what the missing ones contributed.
     *
     * <p>Without a locked snapshot of the running version (after a switch of the version), and for one that
     * has less than its rows, there is only the snapshot stored with the first row that is left: it knows the
     * missing rows before that row, not those after it.
     */
    private TrustSnapshot ofDeletedRows(
            Optional<TrustSnapshot> locked,
            List<TrustLedgerEntry> rows,
            TrustSnapshot initial,
            TrustEvaluationContext context) {
        if (locked.isPresent() && policyVersion.equals(locked.get().trustPolicyVersion())) {
            TrustLedgerFold left = new TrustLedgerFold(engine, initial);
            rows.forEach(left::apply);
            int positive = locked.get().positiveEvidenceMass() - left.snapshot().positiveEvidenceMass();
            int negative = locked.get().negativeEvidenceMass() - left.snapshot().negativeEvidenceMass();
            int count = locked.get().effectiveEvidenceCount() - left.snapshot().effectiveEvidenceCount();
            if (positive >= 0 && negative >= 0 && count >= 0) {
                return engine.snapshotOf(initial.subject(), initial.domain(), context, positive, negative, count);
            }
        }
        return rows.stream().findFirst()
                .map(TrustLedgerEntry::previousSnapshot)
                .filter(previous -> previous.effectiveEvidenceCount() > 0
                        && !previous.lastEvaluatedAt().isAfter(context.evaluatedAt()))
                .orElse(initial);
    }

    /** The newest row can be among the missing ones; the snapshot's time does not go back behind it. */
    private TrustSnapshot endingNoEarlierThan(Optional<TrustSnapshot> locked, TrustSnapshot folded) {
        return locked.filter(snapshot -> policyVersion.equals(snapshot.trustPolicyVersion()))
                .map(TrustSnapshot::lastEvaluatedAt)
                .filter(last -> last != null && last.isAfter(folded.lastEvaluatedAt()))
                .map(last -> engine.snapshotOf(folded.subject(), folded.domain(),
                        new TrustEvaluationContext(last, folded.trustPolicyVersion(), folded.snapshotSchemaVersion()),
                        folded.positiveEvidenceMass(), folded.negativeEvidenceMass(), folded.effectiveEvidenceCount()))
                .orElse(folded);
    }

    private static int compareEntries(TrustLedgerEntry left, TrustLedgerEntry right) {
        return compareCanonical(left, right.evaluatedAt(), right.ledgerEntryId());
    }

    private static int compareCanonical(TrustLedgerEntry entry, Instant evaluatedAt, UUID ledgerEntryId) {
        int byTime = entry.evaluatedAt().compareTo(evaluatedAt);
        if (byTime != 0) {
            return byTime;
        }
        return entry.ledgerEntryId().compareTo(ledgerEntryId);
    }

    private static TrustShadowFailureStage classifyFailure(RuntimeException ex) {
        if (ex instanceof UnsupportedOperationException) {
            return TrustShadowFailureStage.OBSERVABILITY_FAILURE;
        }
        if (ex instanceof IllegalArgumentException || ex instanceof IllegalStateException) {
            return TrustShadowFailureStage.EVIDENCE_MAPPING_FAILURE;
        }
        return TrustShadowFailureStage.LEDGER_APPEND_FAILURE;
    }

    private static UUID deterministicId(String material) {
        return UUID.nameUUIDFromBytes(material.getBytes(StandardCharsets.UTF_8));
    }
}
