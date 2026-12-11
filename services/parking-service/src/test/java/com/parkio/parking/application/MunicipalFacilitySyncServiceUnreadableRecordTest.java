package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalParkingSourceAdapter;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.schema.FeedRecords;
import com.parkio.parking.infrastructure.anpark.AnparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.anpark.AnparkNormalizer;
import com.parkio.parking.infrastructure.anpark.AnparkRecordValidator;
import com.parkio.parking.infrastructure.client.AnparkParkingClient;
import com.parkio.parking.infrastructure.client.IsparkParkingClient;
import com.parkio.parking.infrastructure.ispark.IsparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.ispark.IsparkNormalizer;
import com.parkio.parking.infrastructure.ispark.IsparkRecordValidator;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

/**
 * Decision D-P10 with a record that names its car park but holds a value that cannot be read: the record is
 * rejected, and the car park it names stays after the stable rejected set reconciles.
 */
class MunicipalFacilitySyncServiceUnreadableRecordTest {
    private static final int LISTED = 61;
    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void anIsparkCarParkWhoseCapacityCannotBeReadStaysAfterThreeRuns() throws Exception {
        StringBuilder json = new StringBuilder("[");
        for (int id = 1; id < LISTED; id++) {
            json.append("{\"parkID\":").append(id).append(",\"parkName\":\"P").append(id)
                    .append("\",\"lat\":\"41.0\",\"lng\":\"29.0\",\"capacity\":10,\"emptyCapacity\":3},");
        }
        json.append("{\"parkID\":61,\"parkName\":\"P61\",\"lat\":\"41.0\",\"lng\":\"29.0\",\"capacity\":\"many\","
                + "\"emptyCapacity\":3}]");
        JsonNode payload = mapper.readTree(json.toString());
        IsparkParkingClient client = mock(IsparkParkingClient.class);
        when(client.fetch()).thenReturn(payload);
        IsparkMunicipalParkingAdapter adapter = new IsparkMunicipalParkingAdapter(client, mapper,
                new IsparkRecordValidator(), new IsparkNormalizer(mapper), new SimpleMeterRegistry());

        assertThat(adapter.rejectedRecords(payload)).containsExactly(
                new RejectedMunicipalRecord("61", List.of(FeedRecords.RECORD_UNREADABLE)));
        assertThat(listedAfterThreeRuns(adapter, IsparkMunicipalParkingAdapter.SOURCE_KEY))
                .contains("61").hasSize(LISTED);
    }

    @Test
    void anAnparkCarParkWhoseCapacityCannotBeReadStaysAfterThreeRuns() throws Exception {
        StringBuilder json = new StringBuilder("[");
        for (int id = 1; id < LISTED; id++) {
            json.append("{\"id\":\"").append(id).append("\",\"name\":\"P").append(id)
                    .append("\",\"type\":\"acik\",\"district\":\"Cankaya\",\"lat\":39.92,\"lng\":32.85,"
                            + "\"capacity\":10,\"schedule\":\"08-18\",\"address\":\"A\",\"active\":true},");
        }
        json.append("{\"id\":\" 61 \",\"name\":\"P61\",\"type\":\"acik\",\"district\":\"Cankaya\",\"lat\":39.92,"
                + "\"lng\":32.85,\"capacity\":\"many\",\"schedule\":\"08-18\",\"address\":\"A\",\"active\":true}]");
        JsonNode payload = mapper.readTree(json.toString());
        AnparkParkingClient client = mock(AnparkParkingClient.class);
        when(client.fetch()).thenReturn(payload);
        AnparkMunicipalParkingAdapter adapter = new AnparkMunicipalParkingAdapter(client, mapper,
                new AnparkRecordValidator(), new AnparkNormalizer(mapper), new SimpleMeterRegistry());

        assertThat(adapter.rejectedRecords(payload)).containsExactly(
                new RejectedMunicipalRecord("61", List.of(FeedRecords.RECORD_UNREADABLE)));
        assertThat(listedAfterThreeRuns(adapter, AnparkMunicipalParkingAdapter.SOURCE_KEY))
                .contains("61").hasSize(LISTED);
    }

    @Test
    void aRecordWhoseIdCannotBeReadEitherNamesNoCarPark() throws Exception {
        JsonNode payload = mapper.readTree("""
                [{"parkID":"sixty-one","parkName":"P61","lat":"41.0","lng":"29.0","capacity":"many"}]
                """);
        IsparkMunicipalParkingAdapter adapter = new IsparkMunicipalParkingAdapter(mock(IsparkParkingClient.class),
                mapper, new IsparkRecordValidator(), new IsparkNormalizer(mapper), new SimpleMeterRegistry());

        assertThat(adapter.rejectedRecords(payload)).containsExactly(
                new RejectedMunicipalRecord(null, List.of(FeedRecords.RECORD_UNREADABLE)));
    }

    /** Three runs of the same feed, every car park of which was active before; returns what the reconcile kept. */
    @SuppressWarnings("unchecked")
    private Set<String> listedAfterThreeRuns(MunicipalParkingSourceAdapter adapter, String sourceKey) {
        UUID sourceId = UUID.randomUUID();
        UUID runId = UUID.randomUUID();
        MunicipalDataSourceRepository sources = mock(MunicipalDataSourceRepository.class);
        MunicipalSourceSyncRunRepository runs = mock(MunicipalSourceSyncRunRepository.class);
        MunicipalFacilityIngestWriter writer = mock(MunicipalFacilityIngestWriter.class);
        OsmImportSupportRepository reconciliation = mock(OsmImportSupportRepository.class);
        when(sources.requireBySourceKey(sourceKey)).thenReturn(new MunicipalDataSourceRepository.Source(
                sourceId, sourceKey, "publisher", "attribution", 300, 900, null, true));
        when(runs.tryStart(eq(sourceId), any(), any())).thenReturn(Optional.of(runId));
        when(runs.isRunning(runId)).thenReturn(true);
        when(runs.complete(eq(runId), any(), any(), any(), any())).thenReturn(true);
        when(writer.latestRunObservations(sourceId)).thenReturn(Map.of());
        when(writer.persistLiveAdapterFacility(eq(sourceId), eq(runId), any(), any(), any(), any()))
                .thenAnswer(inv -> new MunicipalFacilityIngestWriter.FacilityPersistResult(
                        UUID.randomUUID(), false, false, false));
        Set<String> active = new HashSet<>();
        for (int id = 1; id <= LISTED; id++) {
            active.add(String.valueOf(id));
        }
        when(reconciliation.activeExternalIds(sourceId)).thenReturn(active);
        MunicipalFacilitySyncService service = new MunicipalFacilitySyncService(List.of(adapter), sources, runs,
                writer, reconciliation, Clock.fixed(Instant.parse("2026-12-11T09:00:00Z"), ZoneOffset.UTC));

        service.sync(sourceKey);
        service.sync(sourceKey);
        verify(reconciliation, never()).deactivateMissing(any(), any(), any(), anyBoolean());
        service.sync(sourceKey);

        ArgumentCaptor<Set<String>> listed = ArgumentCaptor.forClass(Set.class);
        verify(reconciliation).deactivateMissing(eq(sourceId), listed.capture(), any(), anyBoolean());
        return listed.getValue();
    }
}
