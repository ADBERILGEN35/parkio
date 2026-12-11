package com.parkio.parking.infrastructure.konya;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.parkio.parking.application.MunicipalFacilityIngestWriter;
import com.parkio.parking.application.MunicipalFacilitySyncService;
import com.parkio.parking.application.port.MunicipalDataSourceRepository;
import com.parkio.parking.application.port.MunicipalSourceSyncRunRepository;
import com.parkio.parking.application.port.OsmImportSupportRepository;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.infrastructure.client.KonyaParkingClient;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Konya lists bays and Parkio stores zones: a run whose zones are all stored is a success, not a partial one. */
class KonyaMunicipalSyncZoneCountTest {
    private static final Instant NOW = Instant.parse("2026-12-11T09:00:00Z");
    private static final UUID SOURCE_ID = UUID.fromString("55555555-5555-5555-5555-555555555555");
    private static final UUID RUN_ID = UUID.fromString("66666666-6666-6666-6666-666666666666");

    @Test
    void aFeedWhoseZonesAreAllStoredIsASuccessCountedInZones() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        ArrayNode fixture = (ArrayNode) mapper.readTree(getClass().getResourceAsStream(
                "/fixtures/municipal/konya/sample-records.json"));
        ArrayNode rows = mapper.createArrayNode();
        // The fixture's one zone without usable coordinates is left out: every remaining zone can be stored.
        fixture.forEach(row -> {
            if (!row.path("bolgeadi").asText().startsWith("MEVLANA")) {
                rows.add(row);
            }
        });
        KonyaParkingClient client = mock(KonyaParkingClient.class);
        when(client.fetch()).thenReturn(rows);
        KonyaMunicipalParkingAdapter adapter = new KonyaMunicipalParkingAdapter(client, mapper,
                new KonyaZoneAggregator(new KonyaCoordinateParser(mapper), new KonyaGeoValidator()),
                new KonyaNormalizer(mapper));
        String key = KonyaMunicipalParkingAdapter.SOURCE_KEY;

        MunicipalDataSourceRepository sources = mock(MunicipalDataSourceRepository.class);
        when(sources.requireBySourceKey(key)).thenReturn(new MunicipalDataSourceRepository.Source(
                SOURCE_ID, key, "publisher", "attribution", 300, 900, null, false));
        MunicipalSourceSyncRunRepository runs = mock(MunicipalSourceSyncRunRepository.class);
        when(runs.tryStart(eq(SOURCE_ID), any(), eq(NOW))).thenReturn(Optional.of(RUN_ID));
        when(runs.isRunning(RUN_ID)).thenReturn(true);
        when(runs.complete(eq(RUN_ID), any(), any(), any(), any())).thenReturn(true);
        MunicipalFacilityIngestWriter ingestWriter = mock(MunicipalFacilityIngestWriter.class);
        when(ingestWriter.persistLiveAdapterFacility(eq(SOURCE_ID), eq(RUN_ID), any(), any(), any(), eq(NOW)))
                .thenAnswer(inv -> new MunicipalFacilityIngestWriter.FacilityPersistResult(
                        UUID.randomUUID(), true, true, false));
        OsmImportSupportRepository setReconciliation = mock(OsmImportSupportRepository.class);
        when(setReconciliation.activeExternalIds(SOURCE_ID)).thenReturn(Set.of());
        MunicipalFacilitySyncService service = new MunicipalFacilitySyncService(List.of(adapter), sources, runs,
                ingestWriter, setReconciliation, Clock.fixed(NOW, ZoneOffset.UTC));

        MunicipalSyncResult result = service.sync(key);

        assertThat(rows.size()).isGreaterThan(3);
        assertThat(result.recordsReceived()).isEqualTo(3);
        assertThat(result.recordsAccepted()).isEqualTo(3);
        assertThat(result.recordsRejected()).isZero();
        assertThat(result.status()).isEqualTo(MunicipalSyncRunStatus.SUCCESS);
    }
}
