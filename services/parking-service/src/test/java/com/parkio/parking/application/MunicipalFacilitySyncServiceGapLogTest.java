package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.parkio.parking.application.MunicipalFacilityIngestWriter.FacilityPersistResult;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.externalsource.schema.SchemaFingerprint;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.IntStream;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;

/** OL-2: car parks that stay missing are a warning once, not three at every run two minutes later. */
class MunicipalFacilitySyncServiceGapLogTest {
    private static final Instant NOW = Instant.parse("2026-12-24T03:00:00Z");
    private static final String IZUM = MunicipalSourceIdentity.IZUM;
    private static final String ISPARK = MunicipalSourceIdentity.ISPARK;
    private static final RejectedMunicipalRecord REJECTED =
            new RejectedMunicipalRecord("bad", List.of("capacity_invalid"));

    private final Map<String, MunicipalParkingSourceAdapter> adapters = Map.of(
            IZUM, mock(MunicipalParkingSourceAdapter.class), ISPARK, mock(MunicipalParkingSourceAdapter.class));
    private final MunicipalDataSourceRepository sources = mock(MunicipalDataSourceRepository.class);
    private final MunicipalSourceSyncRunRepository runs = mock(MunicipalSourceSyncRunRepository.class);
    private final MunicipalFacilityIngestWriter ingestWriter = mock(MunicipalFacilityIngestWriter.class);
    private final OsmImportSupportRepository links = mock(OsmImportSupportRepository.class);
    private final Logger logger = (Logger) LoggerFactory.getLogger(MunicipalFacilitySyncService.class);
    private final ListAppender<ILoggingEvent> log = new ListAppender<>();

    private MunicipalFacilitySyncService service;

    @BeforeEach
    void start() {
        adapters.forEach((key, adapter) -> {
            when(adapter.sourceKey()).thenReturn(key);
            when(adapter.reconciliationMode()).thenReturn(ReconciliationMode.AUTHORITATIVE_FULL_SET);
            when(sources.requireBySourceKey(key)).thenReturn(new MunicipalDataSourceRepository.Source(
                    idOf(key), key, "publisher", "attribution", 300, 900, null, true));
        });
        when(runs.tryStart(any(), any(), any())).thenReturn(Optional.of(new UUID(0, 1)));
        when(runs.isRunning(any())).thenReturn(true);
        when(runs.complete(any(), any(), any(), any(), any())).thenReturn(true);
        when(ingestWriter.persistLiveAdapterFacility(any(), any(), any(), any(), any(), any()))
                .thenReturn(new FacilityPersistResult(new UUID(0, 2), false, false, false));
        service = newService();
        log.start();
        logger.addAppender(log);
    }

    @AfterEach
    void stop() {
        logger.detachAppender(log);
    }

    @Test
    void theSameMissingCarParksAreAWarningOnce() {
        MunicipalSyncResult first = run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));
        List<String> warned = gapLines();
        MunicipalSyncResult second = run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));
        List<String> repeated = gapLines();
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));

        assertThat(warned).extracting(MunicipalFacilitySyncServiceGapLogTest::levelAndName).containsExactly(
                "WARN municipal_sync_skip_reconcile_incomplete_snapshot",
                "WARN municipal_sync_missing_facilities",
                "WARN municipal_sync_active_exceeds_set");
        // The lines stay, with the same words: an operator finds the missing car parks in the last run too.
        assertThat(repeated).isEqualTo(warned.stream().map(line -> line.replaceFirst("WARN", "INFO")).toList());
        assertThat(repeated.get(1)).contains("unexplainedIds=\"C\"");
        assertThat(gapLines()).isEqualTo(repeated);
        // The metrics and their alerts are made from the result.
        assertThat(second).isEqualTo(first);
    }

    @Test
    void anotherMissingCarParkIsAWarningAgain() {
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));
        gapLines();

        run(IZUM, Set.of("A", "B", "C"), List.of("B", "C"));

        assertThat(levels()).containsExactly("WARN", "WARN", "WARN");
    }

    @Test
    void aGapThatClosedAndCameBackIsAWarningAgain() {
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));
        gapLines();

        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B", "C"));
        assertThat(gapLines()).isEmpty();
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));

        assertThat(levels()).containsExactly("WARN", "WARN", "WARN");
    }

    @Test
    void aFailedRunBetweenTwoEqualGapsIsNoNews() {
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));
        when(adapters.get(IZUM).fetch()).thenThrow(new IllegalStateException("feed down"));
        service.sync(IZUM);
        gapLines();

        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));

        assertThat(levels()).containsExactly("INFO", "INFO", "INFO");
    }

    @Test
    void theFirstRunAfterAStartWarns() {
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));
        gapLines();

        service = newService();
        run(IZUM, Set.of("A", "B", "C"), List.of("A", "B"));

        assertThat(levels()).containsExactly("WARN", "WARN", "WARN");
    }

    @Test
    void theSameCarParksMissingFromAnotherSourceAreNewsOfTheirOwn() {
        run(IZUM, Set.of("A", "B"), List.of("A"));
        gapLines();

        run(ISPARK, Set.of("A", "B"), List.of("A"), REJECTED);

        assertThat(gapLines()).extracting(MunicipalFacilitySyncServiceGapLogTest::levelAndName)
                .containsExactly("WARN municipal_sync_skip_reconcile_untrusted_snapshot");
    }

    @Test
    void aListWithABadRecordThatKeepsItsGapIsAWarningOnce() {
        run(ISPARK, Set.of("A", "B"), List.of("A"), REJECTED);
        gapLines();

        run(ISPARK, Set.of("A", "B"), List.of("A"), REJECTED);

        assertThat(gapLines()).extracting(MunicipalFacilitySyncServiceGapLogTest::levelAndName)
                .containsExactly("INFO municipal_sync_skip_reconcile_untrusted_snapshot");
    }

    /** From the third run on the rejected record counts as known, and the list that shrank has a line of its own. */
    @Test
    void aListThatShrankIsAWarningOnce() {
        Set<String> active = Set.copyOf(ids(201));
        List<String> listed = ids(99);
        IntStream.range(0, 2).forEach(run -> run(ISPARK, active, listed, REJECTED));
        gapLines();

        run(ISPARK, active, listed, REJECTED);
        List<String> third = gapLines();
        run(ISPARK, active, listed, REJECTED);

        assertThat(third).extracting(MunicipalFacilitySyncServiceGapLogTest::levelAndName).containsExactly(
                "WARN municipal_sync_skip_reconcile_stable_rejected_shrink",
                "INFO municipal_sync_skip_reconcile_untrusted_snapshot");
        assertThat(third.getFirst()).endsWith("previouslyActive=201 listed=100 missing=102");
        assertThat(levels()).containsExactly("INFO", "INFO");
    }

    private MunicipalSyncResult run(
            String sourceKey, Set<String> active, List<String> listed, RejectedMunicipalRecord... rejected) {
        MunicipalParkingSourceAdapter adapter = adapters.get(sourceKey);
        ArrayNode payload = new ObjectMapper().createArrayNode();
        Collections.nCopies(listed.size() + rejected.length, 0).forEach(record -> payload.addObject());
        doReturn(payload).when(adapter).fetch();
        when(adapter.validateContract(payload)).thenReturn(new SchemaFingerprint("test", List.of()));
        when(adapter.countAuthoritativeValidUniqueFacilityExternalIds(payload)).thenReturn(listed.size());
        when(adapter.normalizeFacilities(eq(payload), any())).thenReturn(listed.stream()
                .map(id -> new NormalizedMunicipalFacility(id, "Operator", MunicipalFacilityType.OFF_STREET, "Park " + id,
                        null, 41.0, 29.0, 10, MunicipalAccessClassification.PUBLIC, Map.of(), "hash-" + id))
                .toList());
        when(adapter.normalizeOccupancy(eq(payload), any())).thenReturn(List.of());
        when(adapter.rejectedRecords(payload)).thenReturn(List.of(rejected));
        when(links.activeExternalIds(idOf(sourceKey))).thenReturn(active);
        return service.sync(sourceKey);
    }

    private MunicipalFacilitySyncService newService() {
        return new MunicipalFacilitySyncService(List.copyOf(adapters.values()), sources, runs, ingestWriter, links,
                Clock.fixed(NOW, ZoneOffset.UTC));
    }

    /** The lines about missing car parks since the last look, with their level. */
    private List<String> gapLines() {
        List<String> lines = log.list.stream()
                .filter(event -> Stream.of("missing_facilities", "active_exceeds_set", "skip_reconcile_")
                        .anyMatch(name -> event.getMessage().startsWith("municipal_sync_" + name)))
                .map(event -> event.getLevel() + " " + event.getFormattedMessage())
                .toList();
        log.list.clear();
        return lines;
    }

    private List<String> levels() {
        return gapLines().stream().map(line -> line.split(" ")[0]).toList();
    }

    private static String levelAndName(String line) {
        return String.join(" ", List.of(line.split(" ")).subList(0, 2));
    }

    private static UUID idOf(String sourceKey) {
        return new UUID(0, sourceKey.hashCode());
    }

    private static List<String> ids(int last) {
        return IntStream.rangeClosed(1, last).mapToObj(String::valueOf).toList();
    }
}
