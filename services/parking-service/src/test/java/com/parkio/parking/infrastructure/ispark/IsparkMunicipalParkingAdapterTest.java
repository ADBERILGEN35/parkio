package com.parkio.parking.infrastructure.ispark;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.externalsource.provider.ParkingDataProviderId;
import com.parkio.parking.externalsource.provider.ProviderCapability;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.infrastructure.client.IsparkParkingClient;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Tag;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mockito;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

@ExtendWith(OutputCaptureExtension.class)
class IsparkMunicipalParkingAdapterTest {
    private static final String METRIC = "parkio.municipal.ispark.rejected_records";
    private static final String SOURCE = "istanbul-ispark-parks";
    private final ObjectMapper mapper = new ObjectMapper();
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private IsparkMunicipalParkingAdapter adapter;

    @BeforeEach
    void setUp() {
        adapter = new IsparkMunicipalParkingAdapter(
                Mockito.mock(IsparkParkingClient.class),
                mapper,
                new IsparkRecordValidator(),
                new IsparkNormalizer(mapper),
                registry);
    }

    @Test
    void aValueThatCannotBeReadCostsThatRecordOnly() throws Exception {
        JsonNode payload = mapper.readTree("""
                [
                  {"parkID":1,"parkName":"A","lat":"41.0","lng":"29.0","capacity":"many","emptyCapacity":3},
                  {"parkID":2,"parkName":"B","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":4}
                ]
                """);

        assertThat(adapter.validateContract(payload)).isNotNull();
        assertThat(adapter.normalizeFacilities(payload, Instant.parse("2026-08-07T10:00:00Z")))
                .extracting(facility -> facility.externalId()).containsExactly("2");
    }

    @Test
    void aRunNamesAndCountsTheRecordsItRejectsOnce(CapturedOutput output) throws Exception {
        JsonNode payload = mapper.readTree("""
                [
                  {"parkID":1,"parkName":"A","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":3},
                  {"parkID":1,"parkName":"Dup","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":1},
                  {"parkID":2,"parkName":"","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":12},
                  {"parkName":"No id","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":1}
                ]
                """);
        Instant now = Instant.parse("2026-08-07T10:00:00Z");

        // What a sync run calls: facilities twice (once to count the valid ones), occupancy once.
        adapter.normalizeFacilities(payload, now);
        adapter.normalizeFacilities(payload, now);
        assertThat(adapter.normalizeOccupancy(payload, now)).hasSize(1);

        String log = output.getOut();
        String line = "municipal_sync_record_rejected sourceKey=" + SOURCE + " ";
        assertThat(log).contains(line + "parkID=\"1\" reasons=park_id_repeated");
        assertThat(log).contains(line + "parkID=\"2\" reasons=name_missing,empty_exceeds_capacity");
        assertThat(log).contains(line + "parkID=\"\" reasons=park_id_missing");
        assertThat(occurrences(log, line)).isEqualTo(3);
        assertThat(log).doesNotContain("No id").doesNotContain("Dup");
        assertThat(rejected("park_id_repeated")).isEqualTo(1.0);
        assertThat(rejected("name_missing")).isEqualTo(1.0);
        assertThat(rejected("empty_exceeds_capacity")).isEqualTo(1.0);
        assertThat(rejected("park_id_missing")).isEqualTo(1.0);
        assertThat(registry.find(METRIC).counters()).allSatisfy(counter ->
                assertThat(counter.getId().getTags()).extracting(Tag::getKey)
                        .containsExactlyInAnyOrder("source_key", "reason"));
    }

    @Test
    void declaresCatalogAlignedCapabilities() {
        assertThat(adapter.sourceKey()).isEqualTo("istanbul-ispark-parks");
        assertThat(adapter.providerId()).isEqualTo(ParkingDataProviderId.ISPARK);
        assertThat(adapter.capabilities()).containsExactlyInAnyOrder(
                ProviderCapability.FACILITY_INVENTORY, ProviderCapability.LIVE_OCCUPANCY);
        assertThat(adapter.reconciliationMode()).isEqualTo(ReconciliationMode.AUTHORITATIVE_FULL_SET);
    }

    @Test
    void normalizesSampleAndSkipsDuplicatesAndInvalids() throws Exception {
        String json = """
                [
                  {"parkID":1,"parkName":"A","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":3,
                   "workHours":"24 Saat","parkType":"AÇIK OTOPARK","freeTime":0,"district":"KADIKÖY","isOpen":1},
                  {"parkID":1,"parkName":"Dup","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":1,
                   "workHours":"24 Saat","parkType":"AÇIK OTOPARK","freeTime":0,"district":"KADIKÖY","isOpen":1},
                  {"parkID":2,"parkName":"","lat":"41.0","lng":"29.0","capacity":10,"emptyCapacity":1,
                   "workHours":"24 Saat","parkType":"AÇIK OTOPARK","freeTime":0,"district":"KADIKÖY","isOpen":1},
                  {"parkID":3,"parkName":"Road","lat":"41.1","lng":"29.1","capacity":20,"emptyCapacity":5,
                   "workHours":"08-20","parkType":"YOL ÜSTÜ","freeTime":0,"district":"ŞİŞLİ","isOpen":1}
                ]
                """;
        JsonNode payload = mapper.readTree(json);
        Instant now = Instant.parse("2026-08-07T10:00:00Z");

        var facilities = adapter.normalizeFacilities(payload, now);
        var occupancy = adapter.normalizeOccupancy(payload, now);

        assertThat(facilities).hasSize(2);
        assertThat(facilities).extracting(f -> f.externalId()).containsExactly("1", "3");
        assertThat(occupancy).hasSize(2);
        assertThat(occupancy.get(0).availableSpaces()).isEqualTo(3);
        adapter.validateContract(payload);
    }

    @Test
    void rejectsContractMissingRequiredFields() throws Exception {
        JsonNode payload = mapper.readTree("[{\"parkID\":1,\"parkName\":\"x\"}]");
        assertThatThrownBy(() -> adapter.validateContract(payload))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("ISPARK contract");
    }

    private double rejected(String reason) {
        Counter counter = registry.find(METRIC).tag("source_key", SOURCE).tag("reason", reason).counter();
        return counter == null ? 0 : counter.count();
    }

    private static int occurrences(String text, String part) {
        return text.split(java.util.regex.Pattern.quote(part), -1).length - 1;
    }
}
