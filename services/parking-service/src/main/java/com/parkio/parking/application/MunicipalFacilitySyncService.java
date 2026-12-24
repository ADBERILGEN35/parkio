package com.parkio.parking.application;

import com.fasterxml.jackson.databind.JsonNode;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalFeedChange;
import com.parkio.parking.externalsource.MunicipalLogText;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSourceFailureCategory;
import com.parkio.parking.externalsource.MunicipalSourceFailureClassifier;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.provider.ParkingProviderCatalog;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import java.time.Clock;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;

/** Orchestration without Spring wiring; database uniqueness provides the cross-node sync lock. */
public class MunicipalFacilitySyncService {
    private static final Logger log = LoggerFactory.getLogger(MunicipalFacilitySyncService.class);
    /** Warn when a successful reconciliation deactivates more than half of prior active links. */
    private static final double LARGE_SHRINK_RATIO = 0.5d;
    /** A run names at most this many refused records in the log and counts the rest. */
    private static final int MAX_REFUSED_RECORD_LINES = 10;
    /** The column size of an external id: one that fits is logged whole. */
    private static final int MAX_LOGGED_ID_LENGTH = 128;

    private final Map<String, MunicipalParkingSourceAdapter> adapters;
    private final MunicipalDataSourceRepository sources;
    private final MunicipalSourceSyncRunRepository runs;
    private final MunicipalFacilityIngestWriter ingestWriter;
    private final OsmImportSupportRepository setReconciliation;
    private final Clock clock;
    private final StableRejectedRecords stableRejected;
    private final KnownFeedAbsences knownIzumAbsences;
    private final MunicipalSyncBackoff backoff = new MunicipalSyncBackoff();
    private final MissingFacilityNews missingFacilityNews = new MissingFacilityNews();

    public MunicipalFacilitySyncService(
            List<MunicipalParkingSourceAdapter> adapters,
            MunicipalDataSourceRepository sources,
            MunicipalSourceSyncRunRepository runs,
            MunicipalFacilityIngestWriter ingestWriter,
            OsmImportSupportRepository setReconciliation,
            Clock clock) {
        this(adapters, sources, runs, ingestWriter, setReconciliation, clock, StableRejectedRecords.defaults());
    }

    public MunicipalFacilitySyncService(
            List<MunicipalParkingSourceAdapter> adapters,
            MunicipalDataSourceRepository sources,
            MunicipalSourceSyncRunRepository runs,
            MunicipalFacilityIngestWriter ingestWriter,
            OsmImportSupportRepository setReconciliation,
            Clock clock,
            StableRejectedRecords stableRejected) {
        this(adapters, sources, runs, ingestWriter, setReconciliation, clock, stableRejected,
                KnownFeedAbsences.none());
    }

    public MunicipalFacilitySyncService(
            List<MunicipalParkingSourceAdapter> adapters,
            MunicipalDataSourceRepository sources,
            MunicipalSourceSyncRunRepository runs,
            MunicipalFacilityIngestWriter ingestWriter,
            OsmImportSupportRepository setReconciliation,
            Clock clock,
            StableRejectedRecords stableRejected,
            KnownFeedAbsences knownIzumAbsences) {
        this.stableRejected = stableRejected;
        this.knownIzumAbsences = knownIzumAbsences;
        this.adapters = adapters.stream().collect(Collectors.toUnmodifiableMap(
                MunicipalParkingSourceAdapter::sourceKey, Function.identity()));
        this.sources = sources;
        this.runs = runs;
        this.ingestWriter = ingestWriter;
        this.setReconciliation = setReconciliation;
        this.clock = clock;
    }

    public MunicipalSyncResult sync(String sourceKey) {
        MunicipalParkingSourceAdapter adapter = adapters.get(sourceKey);
        if (adapter == null) throw new IllegalArgumentException("Unknown municipal source: " + sourceKey);
        MunicipalDataSourceRepository.Source source = sources.requireBySourceKey(sourceKey);
        Instant started = clock.instant();
        var pause = backoff.active(sourceKey, started);
        if (pause.isPresent()) {
            // The provider turned the last run away (a 429, or a known refusal window): no request until then.
            log.info("municipal_sync_skipped sourceKey={} reason=backoff errorCategory={} until={}",
                    sourceKey, pause.get().category(), pause.get().until());
            return result(MunicipalSyncRunStatus.SKIPPED, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                    pause.get().category(), "backing off until " + pause.get().until());
        }
        var runId = runs.tryStart(source.id(), UUID.randomUUID().toString(), started);
        if (runId.isEmpty()) {
            log.info("municipal_sync_skipped sourceKey={} reason=concurrent_run", sourceKey);
            return result(MunicipalSyncRunStatus.SKIPPED, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                    "concurrent_run", null);
        }

        log.info("municipal_sync_start sourceKey={} runId={}", sourceKey, runId.get());
        SchemaFingerprint fingerprint = null;
        try {
            JsonNode payload = adapter.fetch();
            fingerprint = adapter.validateContract(payload);
            // Authoritative reconciliation needs a trust signal that is independent from how adapters
            // filter "non-active" members (e.g. inventory-only feeds where active=false is legitimate).
            int authoritativeValidUniqueExternalIds =
                    adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload);
            // Whole microseconds, as the database keeps them. It rounds the time of the readings that are written
            // together in another way than that of a single one, and a run has to have one time.
            Instant fetchedAt = clock.instant().truncatedTo(ChronoUnit.MICROS);
            List<NormalizedMunicipalFacility> normalized = adapter.normalizeFacilities(payload, fetchedAt);
            Map<String, NormalizedMunicipalOccupancy> occupancy = adapter.normalizeOccupancy(payload, fetchedAt)
                    .stream().collect(Collectors.toMap(
                            NormalizedMunicipalOccupancy::externalId, Function.identity(), (first, repeat) -> first));
            // Operator visibility only (CL-F22, owner option C): did a feed without source timestamps
            // repeat its previous run? The readings keep their fetch time, so public freshness and
            // counts do not change; the metrics turn a streak into an alertable age.
            MunicipalFeedChange feedChange =
                    UnchangedFeed.compare(occupancy, ingestWriter.latestRunObservations(source.id()), fetchedAt);

            Set<String> previouslyActive = Set.copyOf(setReconciliation.activeExternalIds(source.id()));
            int inserted = 0, updated = 0, unchanged = 0, occupancyInserted = 0, reactivated = 0, refused = 0;
            Set<String> seen = new HashSet<>();
            Map<String, MunicipalFacilityIngestWriter.FacilityPersistResult> written =
                    writeUnchanged(source.id(), runId.get(), sourceKey, normalized, occupancy, fetchedAt);
            for (NormalizedMunicipalFacility facility : normalized) {
                // Seen even if the database refuses it below: it is still in the feed, and a run that saw
                // more than it accepted does not reconcile, so it is not deactivated as missing.
                seen.add(facility.externalId());
                MunicipalFacilityIngestWriter.FacilityPersistResult persisted;
                try {
                    persisted = written.get(facility.externalId());
                    if (persisted == null) persisted = ingestWriter.persistLiveAdapterFacility(
                            source.id(),
                            runId.get(),
                            sourceKey,
                            facility,
                            occupancy.get(facility.externalId()),
                            fetchedAt);
                } catch (DataIntegrityViolationException refusedRecord) {
                    // One record the database cannot store must not cost the rest of the feed its readings.
                    // The log gets its id and the kind of refusal only: the database message can quote the row.
                    refused++;
                    if (refused <= MAX_REFUSED_RECORD_LINES) {
                        log.warn("municipal_sync_record_refused sourceKey={} runId={} externalId=\"{}\" reason={}",
                                sourceKey, runId.get(), printable(facility.externalId()),
                                refusedRecord.getClass().getSimpleName());
                    }
                    continue;
                }
                if (persisted.inserted()) inserted++;
                else if (persisted.changed()) updated++;
                else unchanged++;
                if (persisted.occupancyInserted()) occupancyInserted++;
                // Existing facility/link row that was not previously active → reactivated by upsert.
                if (!persisted.inserted() && !previouslyActive.contains(facility.externalId())) {
                    reactivated++;
                }
            }

            if (refused > MAX_REFUSED_RECORD_LINES) {
                log.warn("municipal_sync_records_refused_not_logged sourceKey={} runId={} refused={} logged={}",
                        sourceKey, runId.get(), refused, MAX_REFUSED_RECORD_LINES);
            }

            Set<String> missing = without(previouslyActive, seen);

            // Authoritative missing-set reconciliation only after a fully successful, non-empty feed.
            int received = adapter.receivedRecordCount(payload).orElse(payload.size());
            int accepted = normalized.size() - refused;
            int rejected = Math.max(0, received - accepted);
            // A feed with records of which none was stored has failed, unless the adapter left valid
            // members out on purpose (an inventory whose facilities are all inactive).
            boolean leftOutOnPurpose = normalized.isEmpty() && authoritativeValidUniqueExternalIds > 0;
            if (received > 0 && accepted == 0 && !leftOutOnPurpose) {
                log.warn("municipal_sync_no_record_stored sourceKey={} runId={} received={} refusedByDatabase={}",
                        sourceKey, runId.get(), received, refused);
                MunicipalSourceFailureCategory category = refused > 0
                        ? MunicipalSourceFailureCategory.DATABASE
                        : MunicipalSourceFailureCategory.INVALID_SOURCE_DATA;
                // Nothing was written, so the links that were active before the run still are.
                return completeFailed(runId.get(), sourceKey, fingerprint, result(
                        MunicipalSyncRunStatus.FAILED, received, 0, rejected, 0, 0, 0, 0, 0, 0,
                        previouslyActive.size(),
                        category.wireValue(), "none of the " + received + " received records was stored"));
            }
            MunicipalSyncRunStatus status = rejected == 0
                    ? MunicipalSyncRunStatus.SUCCESS : MunicipalSyncRunStatus.PARTIAL_SUCCESS;

            int deactivated = 0;
            boolean incompleteSnapshotSkipped = false;
            boolean reconciled = false;
            if (isAuthoritativeSet(
                    adapter,
                    status,
                    accepted,
                    seen,
                    authoritativeValidUniqueExternalIds,
                    received)) {
                // Never deactivate unless this execution still owns the RUNNING lease.
                if (!runs.isRunning(runId.get())) {
                    log.warn(
                            "municipal_sync_ownership_lost sourceKey={} runId={} phase=before_reconcile",
                            sourceKey, runId.get());
                    return ownershipLost();
                }
                // IZUM-only incomplete snapshot guard: intermittent smaller SUCCESS feeds
                // (historically 5–8 rows) must not mass soft-deactivate still-real facilities
                // (e.g. Hatay Katlı Pazaryeri). Other AUTHORS (ANPARK active=false filtering,
                // ISPARK shrinks) keep normal missing-set reconciliation because their fetch
                // path already encodes intentional absence.
                // Equal-cardinality swaps may still deactivate. accepted==0 remains allowed for
                // trustworthy all-inactive authoritative feeds.
                if (IzumMunicipalParkingAdapter.SOURCE_KEY.equals(sourceKey)
                        && accepted > 0
                        && accepted < previouslyActive.size()
                        && authoritativeValidUniqueExternalIds <= accepted) {
                    incompleteSnapshotSkipped = true;
                    logGap(sourceKey, missing,
                            "municipal_sync_skip_reconcile_incomplete_snapshot sourceKey={} "
                                    + "previouslyActive={} accepted={} received={} "
                                    + "authoritativeValid={}",
                            sourceKey,
                            previouslyActive.size(),
                            accepted,
                            received,
                            authoritativeValidUniqueExternalIds);
                } else {
                    reconciled = true;
                    deactivated = setReconciliation.deactivateMissing(
                            source.id(), seen, fetchedAt, true);
                    if (previouslyActive.size() > 0
                            && deactivated > previouslyActive.size() * LARGE_SHRINK_RATIO) {
                        log.warn(
                                "municipal_sync_large_shrink sourceKey={} previouslyActive={} "
                                        + "deactivated={} accepted={}",
                                sourceKey, previouslyActive.size(), deactivated, accepted);
                    }
                }
            }

            if (reconciled) {
                stableRejected.reset(sourceKey);
            } else if (adapter.reconciliationMode() == ReconciliationMode.AUTHORITATIVE_FULL_SET
                    && !incompleteSnapshotSkipped
                    && seen.size() == accepted) {
                // Decision D-P10: a list that rejects the same few records run after run is complete. Car
                // parks absent from the whole list leave; a rejected record that still names a car park keeps it.
                List<RejectedMunicipalRecord> rejectedRecords = adapter.rejectedRecords(payload);
                if (stableRejected.observe(sourceKey, rejectedRecords, received)) {
                    Set<String> listed = new HashSet<>(seen);
                    for (RejectedMunicipalRecord record : rejectedRecords) {
                        if (record.externalId() != null) {
                            listed.add(record.externalId());
                        }
                    }
                    Set<String> notListed = without(previouslyActive, listed);
                    // A list that suddenly shrinks keeps the safe behaviour: nothing leaves, and the run counts
                    // as incomplete below. IZUM keeps its own rule that a smaller list never removes anything.
                    boolean shrinks = IzumMunicipalParkingAdapter.SOURCE_KEY.equals(sourceKey)
                            ? listed.size() < previouslyActive.size()
                            : notListed.size() > previouslyActive.size() * LARGE_SHRINK_RATIO;
                    if (shrinks) {
                        logGap(sourceKey, notListed,
                                "municipal_sync_skip_reconcile_stable_rejected_shrink sourceKey={} "
                                        + "previouslyActive={} listed={} missing={}",
                                sourceKey, previouslyActive.size(), listed.size(), notListed.size());
                    } else {
                        if (!runs.isRunning(runId.get())) {
                            log.warn("municipal_sync_ownership_lost sourceKey={} runId={} phase=before_reconcile",
                                    sourceKey, runId.get());
                            return ownershipLost();
                        }
                        reconciled = true;
                        deactivated = setReconciliation.deactivateMissing(source.id(), listed, fetchedAt, true);
                        log.info("municipal_sync_reconcile_stable_rejected_set sourceKey={} rejected={} "
                                        + "received={} deactivated={}",
                                sourceKey, rejectedRecords.size(), received, deactivated);
                    }
                }
            }

            // An authoritative feed that could not reconcile (invalid rows make it untrustworthy) keeps
            // listing facilities that left it, run after run: every source says so in the log. An empty
            // feed has no row to distrust and is not reported.
            if (!reconciled && adapter.reconciliationMode() == ReconciliationMode.AUTHORITATIVE_FULL_SET) {
                if (!incompleteSnapshotSkipped && received > 0) {
                    logGap(sourceKey, missing,
                            "municipal_sync_skip_reconcile_untrusted_snapshot sourceKey={} "
                                    + "previouslyActive={} accepted={} received={} "
                                    + "authoritativeValid={}",
                            sourceKey,
                            previouslyActive.size(),
                            accepted,
                            received,
                            authoritativeValidUniqueExternalIds);
                }
                // A smaller IZUM feed that could not reconcile counts as an incomplete snapshot too
                // (#246 review N2); otherwise one bad row in every short feed would hide the streak.
                if (IzumMunicipalParkingAdapter.SOURCE_KEY.equals(sourceKey)
                        && accepted < previouslyActive.size()) {
                    incompleteSnapshotSkipped = true;
                } else if (!IzumMunicipalParkingAdapter.SOURCE_KEY.equals(sourceKey) && received > 0) {
                    // Every other provider's skipped reconciliation counts too (decision D-P10), so a list
                    // that keeps removed car parks raises the incomplete-snapshot alert instead of staying silent.
                    incompleteSnapshotSkipped = true;
                }
            }

            // Which car parks a smaller İZUM list left out, for the operator alert only: nothing below
            // changes what stays active. An entry of the known list explains a gap; anything else does not.
            Set<String> knownAbsent = Set.of();
            boolean onlyKnownAbsences = false;
            if (incompleteSnapshotSkipped && IzumMunicipalParkingAdapter.SOURCE_KEY.equals(sourceKey)) {
                knownAbsent = knownAbsent(source.id(), missing, fetchedAt);
                Set<String> unexplained = without(missing, knownAbsent);
                onlyKnownAbsences = rejected == 0 && unexplained.isEmpty() && !knownAbsent.isEmpty();
                logGap(sourceKey, missing,
                        "municipal_sync_missing_facilities sourceKey={} runId={} rejected={} known={} knownIds=\"{}\" "
                                + "unexplained={} unexplainedIds=\"{}\"",
                        sourceKey, runId.get(), rejected, knownAbsent.size(), printable(knownAbsent),
                        unexplained.size(), printable(unexplained));
            }

            int activeLinkCount = setReconciliation.activeExternalIds(source.id()).size();
            if (status == MunicipalSyncRunStatus.SUCCESS && accepted != seen.size()) {
                log.warn(
                        "municipal_sync_set_mismatch sourceKey={} accepted={} uniqueSeen={}",
                        sourceKey, accepted, seen.size());
            }
            if (status == MunicipalSyncRunStatus.SUCCESS
                    && isAuthoritativeSet(
                            adapter,
                            status,
                            accepted,
                            seen,
                            authoritativeValidUniqueExternalIds,
                            received)
                    && activeLinkCount > seen.size()) {
                logGap(sourceKey, missing,
                        "municipal_sync_active_exceeds_set sourceKey={} activeLinks={} authoritativeSet={}",
                        sourceKey, activeLinkCount, seen.size());
            } else if (reconciled) {
                missingFacilityNews.closed(sourceKey);
            }

            MunicipalSyncResult result = new MunicipalSyncResult(status, received, accepted, rejected,
                    inserted, updated, unchanged, occupancyInserted, deactivated, reactivated,
                    activeLinkCount, null, null, incompleteSnapshotSkipped, feedChange,
                    knownAbsent.size(), onlyKnownAbsences);
            if (!runs.complete(runId.get(), clock.instant(), result, fingerprint, null)) {
                log.warn(
                        "municipal_sync_complete_ignored sourceKey={} runId={} reason=ownership_lost",
                        sourceKey, runId.get());
                return ownershipLost();
            }
            sources.markSuccessful(source.id(), clock.instant());
            log.info(
                    "municipal_sync_complete sourceKey={} runId={} status={} received={} accepted={} rejected={} "
                            + "inserted={} updated={} unchanged={} occupancyInserted={} deactivated={} reactivated={} "
                            + "activeLinks={} uniqueUfid={} errorCategory=none recovery=false",
                    sourceKey, runId.get(), status, received, accepted, rejected,
                    inserted, updated, unchanged, occupancyInserted, deactivated, reactivated,
                    activeLinkCount, seen.size());
            if (rejected > 0) {
                log.warn("municipal_sync_partial_rejection sourceKey={} rejected={}", sourceKey, rejected);
            }
            return result;
        } catch (RuntimeException failure) {
            backoff.afterFailure(sourceKey, adapter, failure, clock.instant()).ifPresent(next ->
                    log.info("municipal_sync_backoff sourceKey={} errorCategory={} until={}",
                            sourceKey, next.category(), next.until()));
            return completeFailed(runId.get(), sourceKey, fingerprint, result(
                    MunicipalSyncRunStatus.FAILED, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                    MunicipalSourceFailureClassifier.wireValue(failure), truncate(failure.getMessage())));
        }
    }

    /** The records whose car park already shows their values, written together; the others are written one by one. */
    private Map<String, MunicipalFacilityIngestWriter.FacilityPersistResult> writeUnchanged(
            UUID sourceId, UUID runId, String sourceKey, List<NormalizedMunicipalFacility> feed,
            Map<String, NormalizedMunicipalOccupancy> occupancy, Instant fetchedAt) {
        try {
            return ingestWriter.persistUnchangedFacilities(
                    sourceId, runId, sourceKey, feed, occupancy, fetchedAt);
        } catch (DataIntegrityViolationException refusedRecord) {
            // The database refused one of them and with it all. Alone, only that one is refused, and named.
            log.info("municipal_sync_unchanged_refused sourceKey={} runId={} reason={}",
                    sourceKey, runId, refusedRecord.getClass().getSimpleName());
            return Map.of();
        }
    }

    /** A line about missing car parks: a warning when they changed since the last run, else information. */
    private void logGap(String sourceKey, Set<String> missing, String line, Object... arguments) {
        log.atLevel(missingFacilityNews.level(sourceKey, line, missing)).log(line, arguments);
    }

    /** Sorted for the log. */
    private static Set<String> without(Set<String> ids, Set<String> others) {
        Set<String> left = new TreeSet<>(ids);
        left.removeAll(others);
        return left;
    }

    /** The missing car parks whose absence is recorded and still holds, sorted for the log. */
    private Set<String> knownAbsent(UUID sourceId, Set<String> missing, Instant now) {
        if (missing.stream().noneMatch(knownIzumAbsences::names)) {
            return Set.of();
        }
        Map<String, Instant> lastSeen = setReconciliation.activeLastSeen(sourceId);
        return missing.stream()
                .filter(id -> knownIzumAbsences.covers(id, lastSeen.get(id), now))
                .collect(Collectors.toCollection(TreeSet::new));
    }

    private MunicipalSyncResult completeFailed(
            UUID runId, String sourceKey, SchemaFingerprint fingerprint, MunicipalSyncResult result) {
        if (!runs.complete(runId, clock.instant(), result, fingerprint, null)) {
            log.warn(
                    "municipal_sync_complete_ignored sourceKey={} runId={} reason=ownership_lost "
                            + "originalCategory={}",
                    sourceKey, runId, result.errorCategory());
            return ownershipLost();
        }
        log.warn("municipal_sync_failed sourceKey={} runId={} status=FAILED attempts=final "
                        + "errorCategory={} recovery=false",
                sourceKey, runId, result.errorCategory());
        return result;
    }

    /**
     * Missing-set soft-deactivation runs only for {@link ReconciliationMode#AUTHORITATIVE_FULL_SET}
     * sources, after a SUCCESS or PARTIAL_SUCCESS run whose snapshot is structurally trustworthy:
     * every received row is a valid, unique member. A PARTIAL_SUCCESS therefore reconciles only
     * when the rows the adapter did not accept are its own intentional filter (ANPARK's
     * {@code active=false} members); a feed with invalid rows has fewer valid ids than received rows
     * and never mass-deactivates. Failed and skipped runs never reconcile, and neither do empty
     * feeds. Policy is source-scoped (never cross-provider).
     */
    static boolean isAuthoritativeSet(
            MunicipalParkingSourceAdapter adapter,
            MunicipalSyncRunStatus status,
            int accepted,
            Set<String> seen,
            int authoritativeValidUniqueExternalIds,
            int received) {
        ReconciliationMode mode = adapter != null
                ? adapter.reconciliationMode()
                : ReconciliationMode.UPSERT_ONLY;
        // Trustworthiness check:
        // - authoritativeValidUniqueExternalIds counts structurally valid unique members
        //   (adapter-specific; for ANPARK it includes active=false rows).
        // - received is the authoritative snapshot cardinality from fetch() output.
        // Reconciliation to an empty active set is allowed ONLY when the authoritative snapshot
        // is structurally trustworthy (valid unique ids == received > 0).
        return (status == MunicipalSyncRunStatus.SUCCESS || status == MunicipalSyncRunStatus.PARTIAL_SUCCESS)
                && mode == ReconciliationMode.AUTHORITATIVE_FULL_SET
                && authoritativeValidUniqueExternalIds > 0
                && authoritativeValidUniqueExternalIds == received
                && seen.size() == accepted;
    }

    /**
     * @deprecated Prefer {@link #isAuthoritativeSet(MunicipalParkingSourceAdapter, MunicipalSyncRunStatus, int, Set)}.
     */
    @Deprecated
    static boolean isAuthoritativeSet(
            String sourceKey, MunicipalSyncRunStatus status, int accepted, Set<String> seen) {
        return ParkingProviderCatalog.isAuthoritativeFullSet(sourceKey)
                && status == MunicipalSyncRunStatus.SUCCESS
                && accepted > 0
                && !seen.isEmpty()
                && seen.size() == accepted;
    }

    private static MunicipalSyncResult ownershipLost() {
        return result(
                MunicipalSyncRunStatus.FAILED,
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                MunicipalSourceFailureCategory.OWNERSHIP_LOST.wireValue(),
                "run ownership lost; sync-control only");
    }

    private static MunicipalSyncResult result(
            MunicipalSyncRunStatus status,
            int received,
            int accepted,
            int rejected,
            int inserted,
            int updated,
            int unchanged,
            int occupancyInserted,
            int deactivated,
            int reactivated,
            int activeLinkCount,
            String category,
            String summary) {
        return new MunicipalSyncResult(
                status,
                received,
                accepted,
                rejected,
                inserted,
                updated,
                unchanged,
                occupancyInserted,
                deactivated,
                reactivated,
                activeLinkCount,
                category,
                summary);
    }

    private static String truncate(String message) {
        if (message == null) return null;
        return message.length() <= 1024 ? message : message.substring(0, 1024);
    }

    /** A provider's id as one quoted log token: its length capped, characters that could break it made safe. */
    private static String printable(String externalId) {
        return MunicipalLogText.quotable(externalId, MAX_LOGGED_ID_LENGTH);
    }

    /** The first ids of a set as one quoted log token; the count next to it says how many there are. */
    private static String printable(Set<String> externalIds) {
        return externalIds.stream().limit(MAX_REFUSED_RECORD_LINES)
                .map(MunicipalFacilitySyncService::printable)
                .collect(Collectors.joining(","));
    }
}
