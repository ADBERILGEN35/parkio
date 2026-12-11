package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.parkio.parking.application.MunicipalFacilityIngestWriter.FacilityPersistResult;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import com.parkio.parking.infrastructure.ispark.IsparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

/**
 * Decision D-P10 for a provider other than IZUM: a record rejected on every run no longer stops the removal of
 * car parks that left the list for ever, and the runs that cannot reconcile count towards the incomplete-snapshot
 * alert.
 */
@ExtendWith(MockitoExtension.class)
class MunicipalFacilitySyncServiceStableRejectedSetTest {
    private static final Instant NOW = Instant.parse("2026-12-11T09:00:00Z");
    private static final UUID SOURCE_ID = UUID.fromString("33333333-3333-3333-3333-333333333333");
    private static final UUID RUN_ID = UUID.fromString("44444444-4444-4444-4444-444444444444");
    private static final String ISPARK = IsparkMunicipalParkingAdapter.SOURCE_KEY;
    private static final String IZUM = IzumMunicipalParkingAdapter.SOURCE_KEY;

    @Mock MunicipalParkingSourceAdapter adapter;
    @Mock MunicipalDataSourceRepository sources;
    @Mock MunicipalSourceSyncRunRepository runs;
    @Mock MunicipalFacilityIngestWriter ingestWriter;
    @Mock OsmImportSupportRepository setReconciliation;

    private final ObjectMapper mapper = new ObjectMapper();
    private MunicipalFacilitySyncService service;

    @BeforeEach
    void setUp() {
        lenient().when(adapter.sourceKey()).thenReturn(ISPARK);
        lenient().when(adapter.reconciliationMode()).thenReturn(ReconciliationMode.AUTHORITATIVE_FULL_SET);
        service = new MunicipalFacilitySyncService(List.of(adapter), sources, runs, ingestWriter,
                setReconciliation, Clock.fixed(NOW, ZoneOffset.UTC));
        lenient().when(sources.requireBySourceKey(ISPARK)).thenReturn(new MunicipalDataSourceRepository.Source(
                SOURCE_ID, ISPARK, "publisher", "attribution", 300, 900, null, true));
        when(runs.tryStart(eq(SOURCE_ID), any(), eq(NOW))).thenReturn(Optional.of(RUN_ID));
        lenient().when(runs.isRunning(RUN_ID)).thenReturn(true);
        when(runs.complete(eq(RUN_ID), any(), any(), any(), any())).thenReturn(true);
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenAnswer(inv -> new FacilityPersistResult(UUID.randomUUID(), false, false, false));
    }

    @Test
    void theSameRejectedRecordForThreeRunsLetsTheListRemoveACarParkThatLeftIt() {
        // 100 records, one rejected on every run (1%); "gone" left the list and is still active.
        ArrayNode payload = payload(100);
        Set<String> listed = ids(99);
        Set<String> previouslyActive = new HashSet<>(ids(100));
        previouslyActive.add("gone");
        stubFetch(payload, listed, previouslyActive,
                List.of(new RejectedMunicipalRecord("100", List.of("capacity_invalid"))));
        Set<String> listedAndRejected = new HashSet<>(listed);
        listedAndRejected.add("100");
        lenient().when(setReconciliation.deactivateMissing(SOURCE_ID, listedAndRejected, NOW, true)).thenReturn(1);

        MunicipalSyncResult first = service.sync(ISPARK);
        MunicipalSyncResult second = service.sync(ISPARK);

        assertThat(first.status()).isEqualTo(MunicipalSyncRunStatus.PARTIAL_SUCCESS);
        assertThat(List.of(first, second)).allMatch(MunicipalSyncResult::incompleteSnapshotSkipped);
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());

        MunicipalSyncResult third = service.sync(ISPARK);

        assertThat(third.incompleteSnapshotSkipped()).isFalse();
        assertThat(third.recordsDeactivated()).isEqualTo(1);
        // The rejected record still names car park "100", so it stays; only "gone" leaves.
        verify(setReconciliation).deactivateMissing(SOURCE_ID, listedAndRejected, NOW, true);
    }

    @Test
    void moreRejectedRecordsThanTheAllowedShareNeverRemoveAnythingAndKeepCountingAsIncomplete() {
        // 3 of 100 records rejected on every run: above the 2% share.
        ArrayNode payload = payload(100);
        Set<String> previouslyActive = new HashSet<>(ids(100));
        previouslyActive.add("gone");
        stubFetch(payload, ids(97), previouslyActive, List.of(
                new RejectedMunicipalRecord("98", List.of("capacity_invalid")),
                new RejectedMunicipalRecord("99", List.of("capacity_invalid")),
                new RejectedMunicipalRecord(null, List.of("park_id_missing"))));

        for (int run = 0; run < 4; run++) {
            assertThat(service.sync(ISPARK).incompleteSnapshotSkipped()).isTrue();
        }
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
    }

    @Test
    void aListThatSuddenlyLosesMoreThanHalfItsCarParksRemovesNothingAndCountsAsIncomplete() {
        // The same rejected record for three runs, but 101 of the 201 active car parks are missing from the list.
        ArrayNode payload = payload(100);
        Set<String> previouslyActive = new HashSet<>(ids(100));
        IntStream.rangeClosed(1, 101).forEach(gone -> previouslyActive.add("gone-" + gone));
        stubFetch(payload, ids(99), previouslyActive,
                List.of(new RejectedMunicipalRecord("100", List.of("capacity_invalid"))));

        for (int run = 0; run < 4; run++) {
            assertThat(service.sync(ISPARK).incompleteSnapshotSkipped()).isTrue();
        }
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
    }

    @Test
    void aFailedRunInsideTheStreakDoesNotStartItAgain() {
        ArrayNode payload = payload(100);
        Set<String> listed = ids(99);
        Set<String> previouslyActive = new HashSet<>(ids(100));
        previouslyActive.add("gone");
        stubFetch(payload, listed, previouslyActive,
                List.of(new RejectedMunicipalRecord("100", List.of("capacity_invalid"))));
        when(adapter.fetch()).thenReturn(payload, payload)
                .thenThrow(new IllegalStateException("feed down")).thenReturn(payload);
        Set<String> listedAndRejected = new HashSet<>(listed);
        listedAndRejected.add("100");

        service.sync(ISPARK);
        service.sync(ISPARK);
        assertThat(service.sync(ISPARK).status()).isEqualTo(MunicipalSyncRunStatus.FAILED);
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());

        service.sync(ISPARK);

        verify(setReconciliation).deactivateMissing(SOURCE_ID, listedAndRejected, NOW, true);
    }

    @Test
    void aRejectedRecordWithoutAnIdKeepsNoCarParkWhenTheSetReconciles() {
        // 2 of 200 records rejected on every run (1%); one of them names no car park.
        ArrayNode payload = payload(200);
        Set<String> listed = ids(198);
        Set<String> previouslyActive = new HashSet<>(listed);
        previouslyActive.add("200");
        previouslyActive.add("gone");
        stubFetch(payload, listed, previouslyActive, List.of(
                new RejectedMunicipalRecord("200", List.of("capacity_invalid")),
                new RejectedMunicipalRecord(null, List.of("park_id_missing"))));
        Set<String> listedAndRejected = new HashSet<>(listed);
        listedAndRejected.add("200");

        service.sync(ISPARK);
        service.sync(ISPARK);
        service.sync(ISPARK);

        verify(setReconciliation).deactivateMissing(SOURCE_ID, listedAndRejected, NOW, true);
    }

    @Test
    void anIzumListThatIsSmallerThanItsActiveCarParksRemovesNothing() {
        // IZUM keeps its own rule: a smaller list never removes anything, a stable rejected set included.
        MunicipalParkingSourceAdapter izum = org.mockito.Mockito.mock(MunicipalParkingSourceAdapter.class);
        when(izum.sourceKey()).thenReturn(IZUM);
        when(izum.reconciliationMode()).thenReturn(ReconciliationMode.AUTHORITATIVE_FULL_SET);
        when(sources.requireBySourceKey(IZUM)).thenReturn(new MunicipalDataSourceRepository.Source(
                SOURCE_ID, IZUM, "publisher", "attribution", 300, 900, null, true));
        MunicipalFacilitySyncService izumService = new MunicipalFacilitySyncService(List.of(izum), sources, runs,
                ingestWriter, setReconciliation, Clock.fixed(NOW, ZoneOffset.UTC));
        ArrayNode payload = payload(100);
        Set<String> previouslyActive = new HashSet<>(ids(100));
        previouslyActive.add("gone");
        stub(izum, payload, ids(99), previouslyActive,
                List.of(new RejectedMunicipalRecord("100", List.of("occupancy_missing"))));

        for (int run = 0; run < 4; run++) {
            assertThat(izumService.sync(IZUM).incompleteSnapshotSkipped()).isTrue();
        }
        verify(setReconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
    }

    private void stubFetch(ArrayNode payload, Set<String> listed, Set<String> previouslyActive,
            List<RejectedMunicipalRecord> rejected) {
        stub(adapter, payload, listed, previouslyActive, rejected);
    }

    private void stub(MunicipalParkingSourceAdapter source, ArrayNode payload, Set<String> listed,
            Set<String> previouslyActive, List<RejectedMunicipalRecord> rejected) {
        lenient().when(source.fetch()).thenReturn(payload);
        when(source.validateContract(payload)).thenReturn(SchemaFingerprint.fromArray(payload));
        when(source.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(listed.size());
        when(source.normalizeFacilities(eq(payload), eq(NOW))).thenReturn(
                listed.stream().sorted().map(MunicipalFacilitySyncServiceStableRejectedSetTest::facility).toList());
        when(source.normalizeOccupancy(eq(payload), eq(NOW))).thenReturn(List.of());
        lenient().when(source.rejectedRecords(payload)).thenReturn(rejected);
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(previouslyActive);
        lenient().when(ingestWriter.latestRunObservations(SOURCE_ID)).thenReturn(Map.of());
    }

    private ArrayNode payload(int records) {
        ArrayNode payload = mapper.createArrayNode();
        IntStream.rangeClosed(1, records).forEach(id -> payload.addObject().put("parkID", id));
        return payload;
    }

    private static Set<String> ids(int last) {
        return IntStream.rangeClosed(1, last).mapToObj(String::valueOf).collect(Collectors.toSet());
    }

    private static NormalizedMunicipalFacility facility(String externalId) {
        return new NormalizedMunicipalFacility(externalId, "Operator", MunicipalFacilityType.OFF_STREET,
                "Park " + externalId, null, 41.0, 29.0, 10, MunicipalAccessClassification.PUBLIC, Map.of(),
                "hash-" + externalId);
    }
}
