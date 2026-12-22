package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.parking.application.MunicipalFacilityIngestWriter.FacilityPersistResult;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.PreviousObservation;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalFeedChange;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.externalsource.MunicipalTimestampProvenance;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.config.ParkingInfrastructureConfig;
import com.parkio.parking.infrastructure.ispark.IsparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.dao.DataIntegrityViolationException;

@ExtendWith({MockitoExtension.class, OutputCaptureExtension.class})
class MunicipalFacilitySyncServiceSetReconciliationTest {
    private static final Instant NOW = Instant.parse("2026-08-05T12:00:00Z");
    private static final UUID SOURCE_ID = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID RUN_ID = UUID.fromString("22222222-2222-2222-2222-222222222222");

    @Mock MunicipalParkingSourceAdapter adapter;
    @Mock MunicipalDataSourceRepository sources;
    @Mock MunicipalSourceSyncRunRepository runs;
    @Mock MunicipalFacilityIngestWriter ingestWriter;
    @Mock OsmImportSupportRepository setReconciliation;

    MunicipalFacilitySyncService service;
    ObjectMapper mapper = new ObjectMapper();

    @BeforeEach
    void setUp() {
        when(adapter.sourceKey()).thenReturn(IzumMunicipalParkingAdapter.SOURCE_KEY);
        lenient().when(adapter.reconciliationMode()).thenReturn(
                com.parkio.parking.externalsource.provider.ReconciliationMode.AUTHORITATIVE_FULL_SET);
        service = new MunicipalFacilitySyncService(
                List.of(adapter),
                sources,
                runs,
                ingestWriter,
                setReconciliation,
                Clock.fixed(NOW, ZoneOffset.UTC));
        lenient().when(sources.requireBySourceKey(IzumMunicipalParkingAdapter.SOURCE_KEY))
                .thenReturn(new MunicipalDataSourceRepository.Source(
                        SOURCE_ID,
                        IzumMunicipalParkingAdapter.SOURCE_KEY,
                        "publisher",
                        "attribution",
                        300,
                        900,
                        null,
                        true));
        when(runs.tryStart(eq(SOURCE_ID), any(), eq(NOW))).thenReturn(Optional.of(RUN_ID));
        lenient().when(runs.isRunning(RUN_ID)).thenReturn(true);
        lenient().when(runs.complete(eq(RUN_ID), any(), any(), any(), any())).thenReturn(true);
    }

    @Test
    void smallerAcceptedSetSkipsMassDeactivation() {
        // IZUM-style incomplete snapshot: previously 3 active, feed returns 2 valid rows.
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        stubSuccessfulFetch(payload, List.of(facility("A"), facility("B")), Set.of("A", "B", "C"));
        when(setReconciliation.activeExternalIds(SOURCE_ID))
                .thenReturn(Set.of("A", "B", "C"))
                .thenReturn(Set.of("A", "B", "C"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.recordsAccepted()).isEqualTo(2);
        assertThat(result.recordsDeactivated()).isZero();
        assertThat(result.activeLinkCount()).isEqualTo(3);
        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        verify(sources).markSuccessful(SOURCE_ID, NOW);
    }

    /** Three active car parks, the feed lists the given ones; C was last seen at the given time. */
    private MunicipalSyncResult syncWithKnownAbsenceOfC(ArrayNode payload, List<String> listed, Instant lastSeenOfC) {
        // Built as the application builds it, so the setting is shown to reach the service.
        MunicipalSourceProperties properties = new MunicipalSourceProperties();
        properties.getIzum().setKnownAbsences(List.of("C:2026-07-20:2026-08-01"));
        service = new ParkingInfrastructureConfig().municipalFacilitySyncService(
                List.of(adapter), sources, runs, ingestWriter, setReconciliation, Clock.fixed(NOW, ZoneOffset.UTC),
                properties);
        stubSuccessfulFetch(payload, listed.stream().map(id -> facility(id)).toList(), Set.copyOf(listed));
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(listed.size());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of("A", "B", "C"));
        lenient().when(setReconciliation.activeLastSeen(SOURCE_ID))
                .thenReturn(Map.of("A", NOW, "B", NOW, "C", lastSeenOfC));
        return service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);
    }

    @Test
    void aGapMadeOnlyOfAKnownAbsenceIsExplainedAndStillRemovesNothing(CapturedOutput output) {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));

        var result = syncWithKnownAbsenceOfC(payload, List.of("A", "B"), Instant.parse("2026-07-20T10:00:00Z"));

        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        assertThat(result.knownAbsentFacilities()).isEqualTo(1);
        assertThat(result.onlyKnownAbsences()).isTrue();
        assertThat(result.activeLinkCount()).isEqualTo(3);
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        assertThat(output).contains("municipal_sync_missing_facilities sourceKey=izmir-izum-otoparklar")
                .contains("rejected=0 known=1 knownIds=\"C\" unexplained=0 unexplainedIds=\"\"");
    }

    @Test
    void anotherMissingCarParkIsNotExplainedByTheKnownOne(CapturedOutput output) {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));

        var result = syncWithKnownAbsenceOfC(payload, List.of("A"), Instant.parse("2026-07-20T10:00:00Z"));

        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        assertThat(result.knownAbsentFacilities()).isEqualTo(1);
        assertThat(result.onlyKnownAbsences()).isFalse();
        assertThat(output).contains("known=1 knownIds=\"C\" unexplained=1 unexplainedIds=\"B\"");
    }

    @Test
    void aKnownCarParkThatCameBackAndLeftAgainIsNotExplained(CapturedOutput output) {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));

        var result = syncWithKnownAbsenceOfC(payload, List.of("A", "B"), Instant.parse("2026-08-03T09:00:00Z"));

        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        assertThat(result.knownAbsentFacilities()).isZero();
        assertThat(result.onlyKnownAbsences()).isFalse();
        assertThat(output).contains("known=0 knownIds=\"\" unexplained=1 unexplainedIds=\"C\"");
    }

    @Test
    void aRejectedRecordIsNotExplainedByAKnownAbsence() {
        // Every active car park but the known one is listed; the third record cannot be read.
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        payload.add(mapper.createObjectNode());

        var result = syncWithKnownAbsenceOfC(payload, List.of("A", "B"), Instant.parse("2026-07-20T10:00:00Z"));

        assertThat(result.recordsRejected()).isEqualTo(1);
        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        assertThat(result.onlyKnownAbsences()).isFalse();
    }

    @Test
    void equalCardinalitySwapStillDeactivatesMissingLinks() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        payload.add(record("D"));
        stubSuccessfulFetch(
                payload,
                List.of(facility("A"), facility("B"), facility("D")),
                Set.of("A", "B", "C"));
        when(setReconciliation.deactivateMissing(
                        eq(SOURCE_ID), eq(Set.of("A", "B", "D")), eq(NOW), eq(true)))
                .thenReturn(1);
        when(setReconciliation.activeExternalIds(SOURCE_ID))
                .thenReturn(Set.of("A", "B", "C"))
                .thenReturn(Set.of("A", "B", "D"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.recordsAccepted()).isEqualTo(3);
        assertThat(result.recordsDeactivated()).isEqualTo(1);
        assertThat(result.activeLinkCount()).isEqualTo(3);
        assertThat(result.incompleteSnapshotSkipped()).isFalse();
        verify(setReconciliation).deactivateMissing(SOURCE_ID, Set.of("A", "B", "D"), NOW, true);
        verify(sources).markSuccessful(SOURCE_ID, NOW);
    }

    @Test
    void intentionalActiveFalseFilterStillReconcilesWhenAcceptedShrinks() {
        // ANPARK-style: structurally valid members include active=false; accepted set is smaller.
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        payload.add(record("C"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(3);
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of(facility("A")));
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID))
                .thenReturn(Set.of("A", "B", "C"))
                .thenReturn(Set.of("A"));
        when(setReconciliation.deactivateMissing(
                        eq(SOURCE_ID), eq(Set.of("A")), eq(NOW), eq(true)))
                .thenReturn(2);
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenReturn(new FacilityPersistResult(UUID.randomUUID(), false, true, false));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(result.recordsAccepted()).isEqualTo(1);
        assertThat(result.recordsDeactivated()).isEqualTo(2);
        verify(setReconciliation).deactivateMissing(SOURCE_ID, Set.of("A"), NOW, true);
    }

    @Test
    void anUnchangedFeedKeepsItsFetchTimeAndIsReportedToOperators() {
        // CL-F22, owner option C: the same records with the same raw hashes as the previous run. Public
        // freshness stays as before (fetch time only); the run reports the repeat for the operator metric.
        Instant previousRun = NOW.minusSeconds(120);
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        stubSuccessfulFetch(payload, List.of(facility("A"), facility("B")),
                List.of(fetchedReading("A"), fetchedReading("B")), Set.of("A", "B"));
        when(ingestWriter.latestRunObservations(SOURCE_ID)).thenReturn(Map.of(
                "A", new PreviousObservation("occupancy-hash-A", previousRun),
                "B", new PreviousObservation("occupancy-hash-B", previousRun)));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        ArgumentCaptor<NormalizedMunicipalOccupancy> stored = ArgumentCaptor.forClass(NormalizedMunicipalOccupancy.class);
        verify(ingestWriter, times(2)).persistLiveAdapterFacility(
                eq(SOURCE_ID), eq(RUN_ID), any(), any(), stored.capture(), eq(NOW));
        assertThat(stored.getAllValues()).allSatisfy(reading -> {
            assertThat(reading.sourceObservedAt()).isNull();
            assertThat(reading.fetchedAt()).isEqualTo(NOW);
        });
        assertThat(result.feedChange()).isEqualTo(new MunicipalFeedChange(true, previousRun, NOW));
    }

    @Test
    void aMovingFeedIsReportedAsChanged() {
        Instant previousRun = NOW.minusSeconds(120);
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        stubSuccessfulFetch(payload, List.of(facility("A"), facility("B")),
                List.of(fetchedReading("A"), fetchedReading("B")), Set.of("A", "B"));
        when(ingestWriter.latestRunObservations(SOURCE_ID)).thenReturn(Map.of(
                "A", new PreviousObservation("occupancy-hash-A", previousRun),
                "B", new PreviousObservation("an-older-hash", previousRun)));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        ArgumentCaptor<NormalizedMunicipalOccupancy> stored = ArgumentCaptor.forClass(NormalizedMunicipalOccupancy.class);
        verify(ingestWriter, times(2)).persistLiveAdapterFacility(
                eq(SOURCE_ID), eq(RUN_ID), any(), any(), stored.capture(), eq(NOW));
        assertThat(stored.getAllValues()).allSatisfy(reading -> assertThat(reading.sourceObservedAt()).isNull());
        assertThat(result.feedChange()).isEqualTo(new MunicipalFeedChange(false, previousRun, NOW));
    }

    @Test
    void upstreamFailureDoesNotDeactivate() {
        when(adapter.fetch()).thenThrow(new IllegalStateException("upstream down"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.FAILED);
        assertThat(result.recordsDeactivated()).isZero();
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        verify(sources, never()).markSuccessful(any(), any());
    }

    @Test
    void partialSuccessDoesNotDeactivate() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of(facility("A")));
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of("A", "B"));
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenReturn(new FacilityPersistResult(UUID.randomUUID(), false, true, false));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(result.recordsDeactivated()).isZero();
        // Smaller than the active set and not reconciled: B stays listed, as with a guard skip, so the
        // run counts toward the incomplete-snapshot streak (#246 review N2).
        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
    }

    @Test
    void aFullSizeUntrustedFeedIsNotAnIncompleteSnapshot() {
        // An invalid row keeps the feed from reconciling, but it is not smaller than the active set:
        // nothing stays listed that a full feed would remove, so the streak does not grow
        // (#246 delta review D1).
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        payload.add(record("C"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(2);
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of(facility("A"), facility("B")));
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of("A", "B"));
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenReturn(new FacilityPersistResult(UUID.randomUUID(), false, true, false));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(result.incompleteSnapshotSkipped()).isFalse();
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
    }

    @Test
    void aSmallerUntrustedFeedOfAnotherSourceCountsAsAnIncompleteSnapshot(CapturedOutput output) {
        // Decision D-P10: the incomplete-snapshot streak and its alert cover every authoritative list, not only
        // İZUM's (#246 delta review D1 had kept them to İZUM), so a list that keeps removed car parks is seen.
        MunicipalParkingSourceAdapter ispark = mock(MunicipalParkingSourceAdapter.class);
        when(ispark.sourceKey()).thenReturn(IsparkMunicipalParkingAdapter.SOURCE_KEY);
        lenient().when(ispark.reconciliationMode()).thenReturn(
                com.parkio.parking.externalsource.provider.ReconciliationMode.AUTHORITATIVE_FULL_SET);
        var isparkService = new MunicipalFacilitySyncService(
                List.of(ispark), sources, runs, ingestWriter, setReconciliation, Clock.fixed(NOW, ZoneOffset.UTC));
        when(sources.requireBySourceKey(IsparkMunicipalParkingAdapter.SOURCE_KEY))
                .thenReturn(new MunicipalDataSourceRepository.Source(
                        SOURCE_ID, IsparkMunicipalParkingAdapter.SOURCE_KEY, "publisher", "attribution", 300, 900,
                        null, true));
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        when(ispark.fetch()).thenReturn(payload);
        when(ispark.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(ispark.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(1);
        when(ispark.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of(facility("A")));
        when(ispark.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of("A", "B", "C"));
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenReturn(new FacilityPersistResult(UUID.randomUUID(), false, true, false));

        var result = isparkService.sync(IsparkMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(result.incompleteSnapshotSkipped()).isTrue();
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        // The log still says that this run did not remove the facilities that left the feed.
        assertThat(output.getOut()).contains("municipal_sync_skip_reconcile_untrusted_snapshot sourceKey="
                + IsparkMunicipalParkingAdapter.SOURCE_KEY + " previouslyActive=3 accepted=1 received=2");
    }

    @Test
    void anEmptyFeedIsNotReportedAsAnUntrustedSnapshot(CapturedOutput output) {
        ArrayNode payload = mapper.createArrayNode();
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(new SchemaFingerprint("empty", List.of()));
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of());
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of());

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.recordsReceived()).isZero();
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        assertThat(output.getOut()).doesNotContain("municipal_sync_skip_reconcile_untrusted_snapshot");
    }

    @Test
    void reactivationIncrementsWhenInactiveLinkReturns() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        // authoritative snapshot is structurally trustworthy even when active-set is non-empty
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(1);
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of(facility("A")));
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of()).thenReturn(Set.of("A"));
        when(setReconciliation.deactivateMissing(eq(SOURCE_ID), eq(Set.of("A")), eq(NOW), eq(true))).thenReturn(0);
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenReturn(new FacilityPersistResult(UUID.randomUUID(), false, true, true));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.recordsReactivated()).isEqualTo(1);
        assertThat(result.recordsInserted()).isZero();
    }

    @Test
    void trustworthyAllInactiveAuthoritativeFeedDeactivatesToEmptyActiveSet() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        payload.add(record("C"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(3);
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of());
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID))
                .thenReturn(Set.of("A", "B", "C"))
                .thenReturn(Set.of());
        when(setReconciliation.deactivateMissing(eq(SOURCE_ID), eq(Set.of()), eq(NOW), eq(true))).thenReturn(3);

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(result.recordsAccepted()).isZero();
        assertThat(result.recordsDeactivated()).isEqualTo(3);
        assertThat(result.activeLinkCount()).isZero();
        verify(setReconciliation).deactivateMissing(SOURCE_ID, Set.of(), NOW, true);
    }

    @Test
    void ownershipLostBeforeReconcileSkipsDeactivate() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        stubSuccessfulFetch(payload, List.of(facility("A")), Set.of("A", "B"));
        when(runs.isRunning(RUN_ID)).thenReturn(false);

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.FAILED);
        assertThat(result.errorCategory()).isEqualTo("ownership_lost");
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        verify(sources, never()).markSuccessful(any(), any());
    }

    @Test
    void lateCompleteDoesNotMarkSuccessful() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        stubSuccessfulFetch(payload, List.of(facility("A")), Set.of("A"));
        when(setReconciliation.deactivateMissing(any(), any(), any(), anyBoolean())).thenReturn(0);
        when(runs.complete(eq(RUN_ID), any(), any(), any(), any())).thenReturn(false);

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.FAILED);
        assertThat(result.errorCategory()).isEqualTo("ownership_lost");
        verify(sources, never()).markSuccessful(any(), any());
    }

    @Test
    void aRepeatedReadingOfOneFacilityDoesNotFailTheRun() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        stubSuccessfulFetch(
                payload, List.of(facility("A")), List.of(fetchedReading("A"), fetchedReading("A")), Set.of("A"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
        assertThat(result.recordsAccepted()).isEqualTo(1);
    }

    @Test
    void aRecordTheDatabaseRefusesIsRejectedAndTheOthersAreStored() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        payload.add(record("C"));
        stubSuccessfulFetch(payload, List.of(facility("A"), facility("B"), facility("C")), Set.of("A", "B", "C"));
        when(ingestWriter.persistLiveAdapterFacility(
                        eq(SOURCE_ID), eq(RUN_ID), any(), eq(facility("B")), any(), eq(NOW)))
                .thenThrow(new DataIntegrityViolationException("value too long"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(result.recordsAccepted()).isEqualTo(2);
        assertThat(result.recordsRejected()).isEqualTo(1);
        verify(ingestWriter, times(3))
                .persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW));
        // B is still in the feed: the run must not take it for a facility that left.
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        verify(sources).markSuccessful(SOURCE_ID, NOW);
    }

    @Test
    void recordsTheDatabaseRefusesAreNamedInTheLogUpToALimit(CapturedOutput output) {
        ArrayNode payload = mapper.createArrayNode();
        List<NormalizedMunicipalFacility> facilities = new ArrayList<>();
        for (int i = 1; i <= 14; i++) {
            payload.add(record("R" + i));
            facilities.add(facility("R" + i));
        }
        payload.add(record("OK"));
        facilities.add(facility("OK"));
        stubSuccessfulFetch(payload, facilities, Set.of());
        when(ingestWriter.persistLiveAdapterFacility(
                        eq(SOURCE_ID), eq(RUN_ID), any(), argThat(facility -> !facility.externalId().equals("OK")),
                        any(), eq(NOW)))
                .thenThrow(new DataIntegrityViolationException("Failing row contains (Name R1, Operator)"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.recordsRejected()).isEqualTo(14);
        String log = output.getOut();
        assertThat(log.split("municipal_sync_record_refused ", -1)).hasSize(10 + 1);
        assertThat(log).contains("municipal_sync_record_refused sourceKey=" + IzumMunicipalParkingAdapter.SOURCE_KEY
                + " runId=" + RUN_ID + " externalId=\"R1\" reason=DataIntegrityViolationException");
        assertThat(log).contains("externalId=\"R10\"").doesNotContain("externalId=\"R11\"");
        assertThat(log).contains("municipal_sync_records_refused_not_logged sourceKey="
                + IzumMunicipalParkingAdapter.SOURCE_KEY + " runId=" + RUN_ID + " refused=14 logged=10");
        // Only the id and the kind of refusal: the database message can quote the row.
        assertThat(log).doesNotContain("Failing row").doesNotContain("Name R1");
    }

    @Test
    void aRefusedRecordWithAnUnprintableIdCannotForgeALogLine(CapturedOutput output) {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("bad\nmunicipal_sync_complete forged"));
        stubSuccessfulFetch(
                payload, List.of(facility("A"), facility("bad\nmunicipal_sync_complete forged")), Set.of("A"));
        when(ingestWriter.persistLiveAdapterFacility(
                        eq(SOURCE_ID), eq(RUN_ID), any(), argThat(facility -> !facility.externalId().equals("A")),
                        any(), eq(NOW)))
                .thenThrow(new DataIntegrityViolationException("value too long"));

        service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(output.getOut())
                .contains("externalId=\"bad?municipal_sync_complete forged\"")
                .doesNotContain("\nmunicipal_sync_complete forged");
    }

    @Test
    void aQuoteOrBackslashInARefusedIdCannotEndItsQuotedToken(CapturedOutput output) {
        String hostile = "B\" reason=none forged=\"\\";
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record(hostile));
        stubSuccessfulFetch(payload, List.of(facility("A"), facility(hostile)), Set.of("A"));
        when(ingestWriter.persistLiveAdapterFacility(
                        eq(SOURCE_ID), eq(RUN_ID), any(), argThat(facility -> !facility.externalId().equals("A")),
                        any(), eq(NOW)))
                .thenThrow(new DataIntegrityViolationException("value too long"));

        service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(output.getOut()).contains(
                "externalId=\"B\\\" reason=none forged=\\\"\\\\\" reason=DataIntegrityViolationException");
    }

    @Test
    void aFeedWithoutOneUsableRecordFailsTheRunAndKeepsItsCounts() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        payload.add(record("B"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of());
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of("A", "B"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.FAILED);
        assertThat(result.errorCategory()).isEqualTo("invalid_source_data");
        assertThat(result.recordsReceived()).isEqualTo(2);
        assertThat(result.recordsRejected()).isEqualTo(2);
        assertThat(result.activeLinkCount()).isEqualTo(2);
        verify(sources, never()).markSuccessful(any(), any());
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
    }

    @Test
    void aFeedTheDatabaseRefusesEntirelyFailsAsADatabaseFailure() {
        ArrayNode payload = mapper.createArrayNode();
        payload.add(record("A"));
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(List.of(facility("A")));
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of("A"));
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenThrow(new DataIntegrityViolationException("null value in column"));

        var result = service.sync(IzumMunicipalParkingAdapter.SOURCE_KEY);

        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.FAILED);
        assertThat(result.errorCategory()).isEqualTo("database");
        assertThat(result.recordsRejected()).isEqualTo(1);
        verify(sources, never()).markSuccessful(any(), any());
    }

    private void stubSuccessfulFetch(
            ArrayNode payload,
            List<NormalizedMunicipalFacility> facilities,
            Set<String> previouslyActive) {
        stubSuccessfulFetch(payload, facilities, List.of(), previouslyActive);
    }

    private void stubSuccessfulFetch(
            ArrayNode payload,
            List<NormalizedMunicipalFacility> facilities,
            List<NormalizedMunicipalOccupancy> occupancy,
            Set<String> previouslyActive) {
        when(adapter.fetch()).thenReturn(payload);
        when(adapter.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        // Trustworthiness for reconciliation: every payload row must be structurally valid and unique
        // to allow AUTHORITATIVE_FULL_SET reconciliation logic to run.
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(payload.size());
        when(adapter.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(facilities);
        when(adapter.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(occupancy);
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(previouslyActive);
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenAnswer(inv -> new FacilityPersistResult(UUID.randomUUID(), true, false, true));
    }

    private static NormalizedMunicipalOccupancy fetchedReading(String externalId) {
        return new NormalizedMunicipalOccupancy(externalId, null, NOW, MunicipalTimestampProvenance.FETCH,
                10, 4, 6, MunicipalOccupancyFreshness.LIVE, "occupancy-hash-" + externalId);
    }

    private ObjectNode record(String ufid) {
        ObjectNode node = mapper.createObjectNode();
        node.put("ufid", ufid);
        node.put("lat", 38.4);
        node.put("lng", 27.1);
        node.set("occupancy", mapper.createObjectNode().set("total",
                mapper.createObjectNode().put("free", 1).put("occupied", 1)));
        return node;
    }

    private static NormalizedMunicipalFacility facility(String externalId) {
        return new NormalizedMunicipalFacility(
                externalId,
                "Operator",
                MunicipalFacilityType.ON_STREET,
                "Name " + externalId,
                null,
                38.4,
                27.1,
                null,
                MunicipalAccessClassification.PUBLIC,
                Map.of(),
                "hash-" + externalId);
    }
}
