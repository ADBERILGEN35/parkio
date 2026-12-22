package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.port.TrustLedgerPort;
import com.parkio.parking.application.port.TrustShadowObserverPort;
import com.parkio.parking.application.port.TrustSnapshotReadPort;
import com.parkio.parking.application.port.TrustSnapshotWritePort;
import com.parkio.parking.application.trust.TrustShadowPolicy;
import com.parkio.parking.application.trust.TrustShadowProcessingResult;
import com.parkio.parking.application.trust.ValidatedOutcomeForTrust;
import com.parkio.parking.domain.ParkingSpotStatus;
import com.parkio.parking.outcome.OutcomeClassification;
import com.parkio.parking.outcome.OutcomeEvaluation;
import com.parkio.parking.outcome.OutcomeReason;
import com.parkio.parking.outcome.OutcomeSnapshot;
import com.parkio.parking.outcome.confidence.OutcomeConfidence;
import com.parkio.parking.outcome.evaluation.OutcomeEvaluationContext;
import com.parkio.parking.outcome.evidence.OutcomeEvidence;
import com.parkio.parking.outcome.history.OutcomeEvaluationTrigger;
import com.parkio.parking.outcome.history.OutcomeHistoryRecord;
import com.parkio.parking.outcome.policy.OutcomePolicyVersion;
import com.parkio.parking.outcome.timeline.OutcomeTimeline;
import com.parkio.parking.trust.TrustDomain;
import com.parkio.parking.trust.TrustEngine;
import com.parkio.parking.trust.TrustEvaluationContext;
import com.parkio.parking.trust.TrustLedgerEntry;
import com.parkio.parking.trust.TrustLedgerFold;
import com.parkio.parking.trust.TrustPolicyConfig;
import com.parkio.parking.trust.TrustReplayer;
import com.parkio.parking.trust.TrustSnapshot;
import com.parkio.parking.trust.TrustSubject;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class TrustShadowApplicationServiceTest {

    @Test
    void appendsShadowTrustUpdateForEligibleReporterOutcome() {
        RecordingLedger ledger = new RecordingLedger(false);
        RecordingSnapshots snapshots = new RecordingSnapshots();
        TrustShadowApplicationService service = new TrustShadowApplicationService(
                ledger,
                snapshots,
                snapshots,
                TrustShadowObserverPort.noop(),
                Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC));

        TrustShadowProcessingResult result = service.process(candidate(
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95));

        assertThat(result.status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        assertThat(ledger.entries).hasSize(1);
        assertThat(snapshots.current).isNotNull();
        assertThat(snapshots.current.domain()).isEqualTo(TrustDomain.PARKING_REPORT_ACCURACY);
    }

    @Test
    void duplicateLedgerWriteIsReportedIdempotently() {
        TrustShadowApplicationService service = new TrustShadowApplicationService(
                new RecordingLedger(true),
                new RecordingSnapshots(),
                new RecordingSnapshots(),
                TrustShadowObserverPort.noop(),
                Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC));

        TrustShadowProcessingResult result = service.process(candidate(
                OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.MULTIPLE_AVAILABLE_VERIFICATIONS,
                95));

        assertThat(result.status()).isEqualTo(TrustShadowProcessingResult.Status.DUPLICATE);
    }

    @Test
    void ambiguousOutcomeIsSkippedWithoutLedgerAppend() {
        RecordingLedger ledger = new RecordingLedger(false);
        TrustShadowApplicationService service = new TrustShadowApplicationService(
                ledger,
                new RecordingSnapshots(),
                new RecordingSnapshots(),
                TrustShadowObserverPort.noop(),
                Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC));

        TrustShadowProcessingResult result = service.process(candidate(
                OutcomeClassification.EXPIRED_WITHOUT_EVIDENCE,
                OutcomeReason.TIME_EXPIRED_NO_EVIDENCE,
                20));

        assertThat(result.status()).isEqualTo(TrustShadowProcessingResult.Status.SKIPPED);
        assertThat(ledger.entries).isEmpty();
    }

    @Test
    void laterEvidencePersistedFirstStillAcceptsEarlierEvidenceAndMatchesReplay() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        for (int trial = 0; trial < 100; trial++) {
            RecordingLedger ledger = new RecordingLedger(false);
            RecordingSnapshots snapshots = new RecordingSnapshots();
            TrustShadowApplicationService service = new TrustShadowApplicationService(
                    ledger,
                    snapshots,
                    snapshots,
                    TrustShadowObserverPort.noop(),
                    Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC));

            TrustShadowProcessingResult later = service.process(candidate(
                    reporter,
                    OutcomeClassification.CONFIRMED_CORRECT,
                    OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                    95,
                    Instant.parse("2026-07-28T10:05:00Z")));
            TrustShadowProcessingResult earlier = service.process(candidate(
                    reporter,
                    OutcomeClassification.LIKELY_CORRECT,
                    OutcomeReason.SINGLE_AVAILABLE_VERIFICATION,
                    80,
                    Instant.parse("2026-07-28T10:00:00Z")));

            assertThat(later.status()).as("trial %s later", trial).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
            assertThat(earlier.status()).as("trial %s earlier", trial).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
            assertThat(ledger.entries).as("trial %s ledger", trial).hasSize(2);
            assertThat(snapshots.current).as("trial %s snapshot", trial).isEqualTo(rebuild(ledger.entries));
        }
    }

    /**
     * PKDB-07 / PKTRUST-08: an update read and folded the subject's whole ledger twice. Evidence that
     * comes after every ledger row now starts from the locked snapshot: across three in-order updates
     * the ledger is read once, for the first (there is no snapshot yet), and the snapshot still equals
     * the fold of the whole ledger.
     */
    @Test
    void inOrderEvidenceStartsFromTheLockedSnapshotAndReadsTheLedgerOnce() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        RecordingLedger ledger = new RecordingLedger(false);
        RecordingSnapshots snapshots = new RecordingSnapshots();
        TrustShadowApplicationService service = new TrustShadowApplicationService(
                ledger,
                snapshots,
                snapshots,
                TrustShadowObserverPort.noop(),
                Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC));

        for (int minute = 0; minute < 3; minute++) {
            assertThat(service.process(candidate(
                            reporter,
                            OutcomeClassification.CONFIRMED_CORRECT,
                            OutcomeReason.COMMUNITY_CLAIM_CONFIRMED,
                            95,
                            Instant.parse("2026-07-28T10:00:00Z").plus(Duration.ofMinutes(minute))))
                    .status()).isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        }

        assertThat(ledger.entries).hasSize(3);
        assertThat(ledger.fullReads).isEqualTo(1);
        assertThat(snapshots.locks).isEqualTo(3);
        assertThat(snapshots.current).isEqualTo(rebuild(ledger.entries));
    }

    /**
     * The outcome retention deletes a reporter's old ledger rows and keeps the snapshot: the next evidence
     * adds to what the reporter had, it does not start them over.
     */
    @Test
    void evidenceAfterTheRetentionDeletedEveryRowGoesOnFromTheKeptSnapshot() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        RecordingLedger ledger = new RecordingLedger(false);
        RecordingSnapshots snapshots = new RecordingSnapshots();
        TrustShadowApplicationService service = service(ledger, snapshots);
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        process(service, reporter, at);
        process(service, reporter, at.plus(Duration.ofMinutes(1)));
        List<TrustLedgerEntry> all = new ArrayList<>(ledger.entries);

        ledger.entries.clear();
        process(service, reporter, at.plus(Duration.ofMinutes(2)));

        all.addAll(ledger.entries);
        assertThat(snapshots.current.effectiveEvidenceCount()).isEqualTo(3);
        assertThat(snapshots.current).isEqualTo(rebuild(all));
    }

    /** The same for evidence that comes out of order: the fold starts from what the deleted rows added up to. */
    @Test
    void outOfOrderEvidenceAfterTheRetentionKeepsWhatTheDeletedRowsAddedUpTo() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        // Between the rows that are left, and before all of them.
        for (int evidenceAtSecond : List.of(180, 90)) {
            RecordingLedger ledger = new RecordingLedger(false);
            RecordingSnapshots snapshots = new RecordingSnapshots();
            TrustShadowApplicationService service = service(ledger, snapshots);
            Instant at = Instant.parse("2026-07-28T10:00:00Z");
            process(service, reporter, at);
            process(service, reporter, at.plus(Duration.ofMinutes(1)));
            process(service, reporter, at.plus(Duration.ofMinutes(2)));
            process(service, reporter, at.plus(Duration.ofMinutes(4)));
            List<TrustLedgerEntry> all = new ArrayList<>(ledger.entries);

            ledger.entries.removeIf(entry -> entry.evaluatedAt().isBefore(at.plus(Duration.ofMinutes(2))));
            all.removeAll(ledger.entries);
            process(service, reporter, at.plus(Duration.ofSeconds(evidenceAtSecond)));

            all.addAll(ledger.entries);
            assertThat(ledger.entries).hasSize(3);
            assertThat(snapshots.current.effectiveEvidenceCount()).isEqualTo(5);
            assertThat(snapshots.current).isEqualTo(rebuild(all));
        }
    }

    /**
     * The retention deletes a spot at a time, so a spot it keeps can have older rows than the spots it
     * deletes: the missing rows then lie between the ones that are left, or after them.
     */
    @Test
    void outOfOrderEvidenceKeepsWhatRowsDeletedFromTheMiddleOrTheEndOfTheHistoryAddedUpTo() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        for (Set<Integer> deletedMinutes : List.of(Set.of(1, 2), Set.of(2, 4), Set.of(0, 1, 2, 4))) {
            RecordingLedger ledger = new RecordingLedger(false);
            RecordingSnapshots snapshots = new RecordingSnapshots();
            TrustShadowApplicationService service = service(ledger, snapshots);
            Instant at = Instant.parse("2026-07-28T10:00:00Z");
            for (int minute : List.of(0, 1, 2, 4)) {
                process(service, reporter, at.plus(Duration.ofMinutes(minute)));
            }
            List<TrustLedgerEntry> all = new ArrayList<>(ledger.entries);

            ledger.entries.removeIf(entry ->
                    deletedMinutes.contains((int) Duration.between(at, entry.evaluatedAt()).toMinutes()));
            all.removeAll(ledger.entries);
            // Twice: the snapshot the first one stores has to account for the missing rows as well.
            process(service, reporter, at.plus(Duration.ofMinutes(3)));
            process(service, reporter, at.plus(Duration.ofSeconds(90)));

            all.addAll(ledger.entries);
            assertThat(snapshots.current).as("deleted %s", deletedMinutes).isEqualTo(rebuild(all));
            assertThat(snapshots.current.effectiveEvidenceCount()).isEqualTo(6);
            assertThat(ledger.entries).allSatisfy(entry ->
                    assertThat(new TrustReplayer().replay(entry).identical()).isTrue());
        }
    }

    /** Under trust-policy-v2 a spot counts once, with its last evidence, and its rows are deleted together. */
    @Test
    void underV2OutOfOrderEvidenceKeepsWhatTheDeletedSpotsAddedUpTo() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        UUID kept = UUID.fromString("33333333-3333-3333-3333-333333333333");
        UUID deleted = UUID.fromString("44444444-4444-4444-4444-444444444444");
        UUID late = UUID.fromString("55555555-5555-5555-5555-555555555555");
        RecordingLedger ledger = new RecordingLedger(false);
        RecordingSnapshots snapshots = new RecordingSnapshots();
        TrustShadowApplicationService service = new TrustShadowApplicationService(ledger, snapshots, snapshots,
                TrustShadowObserverPort.noop(), Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC),
                new TrustShadowPolicy(TrustPolicyConfig.POLICY_VERSION_V2));
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        processV2(service, reporter, kept, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, at);
        processV2(service, reporter, deleted, OutcomeClassification.LIKELY_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION, at.plus(Duration.ofMinutes(1)));
        processV2(service, reporter, deleted, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, at.plus(Duration.ofMinutes(2)));
        processV2(service, reporter, kept, OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.MODERATOR_REJECTION, at.plus(Duration.ofMinutes(4)));
        List<TrustLedgerEntry> all = new ArrayList<>(ledger.entries);

        ledger.entries.removeIf(entry -> entry.evidence().evidenceGroupId().equals(deleted));
        assertThat(ledger.entries).hasSize(2);
        all.removeAll(ledger.entries);
        processV2(service, reporter, late, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, at.plus(Duration.ofMinutes(3)));

        all.addAll(ledger.entries);
        List<TrustLedgerEntry> ordered = all.stream()
                .sorted(Comparator.comparing(TrustLedgerEntry::evaluatedAt)).toList();
        TrustLedgerFold whole = new TrustLedgerFold(new TrustEngine(), new TrustEngine().initialSnapshot(
                ordered.get(0).subject(), ordered.get(0).domain(), TrustLedgerFold.contextOf(ordered.get(0))));
        ordered.forEach(whole::apply);
        assertThat(snapshots.current).isEqualTo(whole.snapshot());
        assertThat(snapshots.current.effectiveEvidenceCount()).isEqualTo(3);
    }

    private static void processV2(TrustShadowApplicationService service, UUID reporter, UUID spot,
            OutcomeClassification classification, OutcomeReason reason, Instant evaluatedAt) {
        assertThat(service.process(new ValidatedOutcomeForTrust(
                outcome(spot, classification, reason, 95, evaluatedAt), reporter)).status())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
    }

    /** A snapshot that lacks a row of the ledger says nothing about deleted rows: the fold repairs it. */
    @Test
    void aSnapshotWithLessThanItsRowsIsRepairedByTheFold() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        RecordingLedger ledger = new RecordingLedger(false);
        RecordingSnapshots snapshots = new RecordingSnapshots();
        TrustShadowApplicationService service = service(ledger, snapshots);
        Instant at = Instant.parse("2026-07-28T10:00:00Z");
        process(service, reporter, at);
        TrustSnapshot afterOne = snapshots.current;
        process(service, reporter, at.plus(Duration.ofMinutes(2)));

        snapshots.current = afterOne;
        process(service, reporter, at.plus(Duration.ofMinutes(1)));

        assertThat(snapshots.current).isEqualTo(rebuild(ledger.entries));
    }

    private static TrustShadowApplicationService service(RecordingLedger ledger, RecordingSnapshots snapshots) {
        return new TrustShadowApplicationService(ledger, snapshots, snapshots, TrustShadowObserverPort.noop(),
                Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC));
    }

    private static void process(TrustShadowApplicationService service, UUID reporter, Instant evaluatedAt) {
        assertThat(service.process(candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, evaluatedAt)).status())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
    }

    /**
     * trust-policy-v2 (D-C2) with evidence of one spot that arrives out of order: the update refolds the
     * ledger in canonical order, so the moderator's rejection (10:05) replaces the confirmation (10:00)
     * and holds against the later negative verification (10:10).
     */
    @Test
    void underV2OutOfOrderEvidenceOfOneSpotRefoldsInCanonicalOrder() {
        UUID reporter = UUID.fromString("11111111-1111-1111-1111-111111111111");
        RecordingLedger ledger = new RecordingLedger(false);
        RecordingSnapshots snapshots = new RecordingSnapshots();
        TrustShadowApplicationService service = new TrustShadowApplicationService(
                ledger,
                snapshots,
                snapshots,
                TrustShadowObserverPort.noop(),
                Clock.fixed(Instant.parse("2026-07-28T11:00:00Z"), ZoneOffset.UTC),
                new TrustShadowPolicy(TrustPolicyConfig.POLICY_VERSION_V2));
        Instant at = Instant.parse("2026-07-28T10:00:00Z");

        assertThat(service.process(candidate(reporter, OutcomeClassification.CONFIRMED_CORRECT,
                OutcomeReason.COMMUNITY_CLAIM_CONFIRMED, 95, at)).status())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        assertThat(service.process(candidate(reporter, OutcomeClassification.LIKELY_INCORRECT,
                OutcomeReason.NEGATIVE_VERIFICATION, 80, at.plus(Duration.ofMinutes(10)))).status())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);
        assertThat(service.process(candidate(reporter, OutcomeClassification.CONFIRMED_INCORRECT,
                OutcomeReason.MODERATOR_REJECTION, 95, at.plus(Duration.ofMinutes(5)))).status())
                .isEqualTo(TrustShadowProcessingResult.Status.APPENDED);

        assertThat(snapshots.current.trustPolicyVersion()).isEqualTo(TrustPolicyConfig.POLICY_VERSION_V2);
        assertThat(snapshots.current.effectiveEvidenceCount()).isEqualTo(1);
        assertThat(snapshots.current.positiveEvidenceMass()).isZero();
        assertThat(snapshots.current.negativeEvidenceMass()).isEqualTo(1_200);
        // The first update (no snapshot yet) and the out-of-order one read the ledger; the in-order one does not.
        assertThat(ledger.fullReads).isEqualTo(2);
        List<TrustLedgerEntry> ordered = ledger.entries.stream()
                .sorted((left, right) -> {
                    int byTime = left.evaluatedAt().compareTo(right.evaluatedAt());
                    return byTime != 0 ? byTime : left.ledgerEntryId().compareTo(right.ledgerEntryId());
                })
                .toList();
        TrustLedgerFold fold = new TrustLedgerFold(new TrustEngine(), new TrustEngine().initialSnapshot(
                ordered.get(0).subject(), ordered.get(0).domain(), TrustLedgerFold.contextOf(ordered.get(0))));
        ordered.forEach(fold::apply);
        assertThat(snapshots.current).isEqualTo(fold.snapshot());
        assertThat(ledger.entries).allSatisfy(entry ->
                assertThat(new TrustReplayer().replay(entry).identical()).isTrue());
    }

    @Test
    void anUnknownPolicyVersionStopsTheStart() {
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> new TrustShadowPolicy("trust-policy-v3"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("trust-policy-v3");
    }

    private static ValidatedOutcomeForTrust candidate(
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence) {
        return candidate(UUID.randomUUID(), classification, reason, confidence, Instant.parse("2026-07-28T10:00:00Z"));
    }

    private static ValidatedOutcomeForTrust candidate(
            UUID reporterUserId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        return new ValidatedOutcomeForTrust(outcome(classification, reason, confidence, evaluatedAt), reporterUserId);
    }

    private static OutcomeHistoryRecord outcome(
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        return outcome(UUID.fromString("22222222-2222-2222-2222-222222222222"), classification, reason, confidence,
                evaluatedAt);
    }

    private static OutcomeHistoryRecord outcome(
            UUID spotId,
            OutcomeClassification classification,
            OutcomeReason reason,
            int confidence,
            Instant evaluatedAt) {
        Instant publishedAt = evaluatedAt.minus(Duration.ofHours(1));
        OutcomePolicyVersion policyVersion = OutcomePolicyVersion.of("outcome-policy-v1");
        OutcomeTimeline timeline = OutcomeTimeline.of(publishedAt, publishedAt.plus(Duration.ofMinutes(10)), List.of());
        OutcomeEvaluation evaluation = new OutcomeEvaluation(
                spotId,
                classification,
                OutcomeConfidence.of(confidence),
                reason,
                Set.of(reason),
                timeline,
                Duration.ofMinutes(60),
                false,
                policyVersion,
                evaluatedAt);
        OutcomeSnapshot snapshot = new OutcomeSnapshot(
                new OutcomeEvidence(
                        spotId,
                        ParkingSpotStatus.ACTIVE,
                        publishedAt.minusSeconds(30),
                        publishedAt,
                        publishedAt.plus(Duration.ofMinutes(10)),
                        evaluatedAt,
                        1,
                        0,
                        0.9,
                        timeline),
                new OutcomeEvaluationContext(evaluatedAt, policyVersion, Duration.ofMinutes(10)),
                evaluation);
        return new OutcomeHistoryRecord(
                UUID.randomUUID(),
                UUID.randomUUID(),
                spotId,
                policyVersion,
                "outcome-snapshot-v1",
                OutcomeEvaluationTrigger.PUBLICATION,
                UUID.randomUUID(),
                evaluatedAt,
                evaluatedAt,
                snapshot,
                classification,
                OutcomeConfidence.of(confidence),
                reason,
                false,
                evaluatedAt);
    }

    private static TrustSnapshot rebuild(List<TrustLedgerEntry> ledger) {
        TrustEngine engine = new TrustEngine();
        List<TrustLedgerEntry> ordered = ledger.stream()
                .sorted((left, right) -> {
                    int byTime = left.evaluatedAt().compareTo(right.evaluatedAt());
                    return byTime != 0 ? byTime : left.ledgerEntryId().compareTo(right.ledgerEntryId());
                })
                .toList();
        TrustSnapshot snapshot = engine.initialSnapshot(
                ordered.get(0).subject(),
                ordered.get(0).domain(),
                new TrustEvaluationContext(
                        ordered.get(0).evaluatedAt(),
                        ordered.get(0).trustPolicyVersion(),
                        ordered.get(0).snapshotSchemaVersion()));
        for (TrustLedgerEntry entry : ordered) {
            snapshot = engine.evaluate(
                            snapshot,
                            entry.evidence(),
                            new TrustEvaluationContext(
                                    entry.evaluatedAt(),
                                    entry.trustPolicyVersion(),
                                    entry.snapshotSchemaVersion()))
                    .resultingSnapshot();
        }
        return snapshot;
    }

    private static final class RecordingLedger implements TrustLedgerPort {
        private final boolean duplicate;
        private final List<TrustLedgerEntry> entries = new ArrayList<>();
        /** Reads of a subject's whole ledger, by either finder. */
        private int fullReads;

        private RecordingLedger(boolean duplicate) {
            this.duplicate = duplicate;
        }

        @Override
        public void append(TrustLedgerEntry entry) {
            if (duplicate) {
                throw new DuplicateTrustLedgerEntryException("duplicate");
            }
            entries.add(entry);
        }

        @Override
        public Optional<TrustLedgerEntry> findByEvaluationId(UUID evaluationId) {
            return entries.stream().filter(entry -> entry.evaluationId().equals(evaluationId)).findFirst();
        }

        @Override
        public List<TrustLedgerEntry> findBySubject(TrustSubject subject) {
            fullReads++;
            return entries.stream()
                    .filter(entry -> entry.subject().equals(subject))
                    .sorted((left, right) -> {
                        int byTime = left.evaluatedAt().compareTo(right.evaluatedAt());
                        return byTime != 0 ? byTime : left.ledgerEntryId().compareTo(right.ledgerEntryId());
                    })
                    .toList();
        }

        @Override
        public List<TrustLedgerEntry> findBySubject(TrustSubject subject, TrustDomain domain, String policyVersion) {
            fullReads++;
            return rows(subject, domain, policyVersion).toList();
        }

        @Override
        public Optional<Instant> latestEvaluatedAt(TrustSubject subject, TrustDomain domain, String policyVersion) {
            return rows(subject, domain, policyVersion).map(TrustLedgerEntry::evaluatedAt).max(Instant::compareTo);
        }

        @Override
        public List<TrustLedgerEntry> findByGroup(
                TrustSubject subject, TrustDomain domain, String policyVersion, UUID evidenceGroupId) {
            return rows(subject, domain, policyVersion)
                    .filter(entry -> entry.evidence().evidenceGroupId().equals(evidenceGroupId))
                    .toList();
        }

        private java.util.stream.Stream<TrustLedgerEntry> rows(
                TrustSubject subject, TrustDomain domain, String policyVersion) {
            return entries.stream()
                    .filter(entry -> entry.subject().equals(subject)
                            && entry.domain() == domain
                            && entry.trustPolicyVersion().equals(policyVersion))
                    .sorted((left, right) -> {
                        int byTime = left.evaluatedAt().compareTo(right.evaluatedAt());
                        return byTime != 0 ? byTime : left.ledgerEntryId().compareTo(right.ledgerEntryId());
                    });
        }
    }

    private static final class RecordingSnapshots implements TrustSnapshotReadPort, TrustSnapshotWritePort {
        private TrustSnapshot current;
        private int locks;

        @Override
        public Optional<TrustSnapshot> lock(TrustSubject subject, TrustDomain domain) {
            locks++;
            return findBySubjectAndDomain(subject, domain);
        }

        @Override
        public Optional<TrustSnapshot> findBySubjectAndDomain(TrustSubject subject, TrustDomain domain) {
            return Optional.ofNullable(current).filter(snapshot ->
                    snapshot.subject().equals(subject) && snapshot.domain() == domain);
        }

        @Override
        public void upsert(TrustSnapshot snapshot) {
            this.current = snapshot;
        }
    }
}
