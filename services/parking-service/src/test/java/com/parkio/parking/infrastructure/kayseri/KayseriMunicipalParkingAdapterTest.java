package com.parkio.parking.infrastructure.kayseri;

import com.parkio.parking.infrastructure.client.Jackson2RestClientBuilder;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.provider.ParkingDataProviderId;
import com.parkio.parking.externalsource.provider.ProviderCapability;
import com.parkio.parking.externalsource.provider.ReconciliationMode;
import com.parkio.parking.infrastructure.client.KayseriParkingClient;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Instant;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mockito;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

@ExtendWith(OutputCaptureExtension.class)
class KayseriMunicipalParkingAdapterTest {
    private static final String METRIC = "parkio.municipal.kayseri.rejected_records";
    private static final String SOURCE = "kayseri-bb-otoparklar";
    private final ObjectMapper mapper = new ObjectMapper();
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private KayseriParkingClient client;
    private KayseriMunicipalParkingAdapter adapter;

    @BeforeEach
    void setUp() {
        client = Mockito.mock(KayseriParkingClient.class);
        adapter = new KayseriMunicipalParkingAdapter(
                client,
                mapper,
                new KayseriRecordValidator(new KayseriGeoValidator()),
                new KayseriNormalizer(mapper),
                registry);
    }

    @Test
    void aRunNamesAndCountsTheRecordsItRejectsOnce(CapturedOutput output) throws Exception {
        JsonNode payload = mapper.readTree("""
                [
                  {"CBNO":2723,"ADI":"A","lat_DD":38.72,"lon_DD":35.49},
                  {"CBNO":2723,"ADI":"Dup","lat_DD":38.72,"lon_DD":35.49},
                  {"CBNO":null,"ADI":"NoId","lat_DD":38.72,"lon_DD":35.49},
                  {"CBNO":2725,"ADI":"Far","lat_DD":0,"lon_DD":0}
                ]
                """);
        Instant now = Instant.parse("2026-08-12T18:00:00Z");

        adapter.normalizeFacilities(payload, now);
        adapter.normalizeFacilities(payload, now);
        assertThat(adapter.normalizeOccupancy(payload, now)).isEmpty();

        String log = output.getOut();
        String line = "municipal_sync_record_rejected sourceKey=" + SOURCE + " ";
        assertThat(log).contains(line + "CBNO=\"2723\" reasons=id_repeated");
        assertThat(log).contains(line + "CBNO=\"\" reasons=id_missing");
        assertThat(log).contains(line + "CBNO=\"2725\" reasons=coordinates_invalid");
        assertThat(occurrences(log, line)).isEqualTo(3);
        assertThat(rejected("id_repeated")).isEqualTo(1.0);
        assertThat(rejected("id_missing")).isEqualTo(1.0);
        assertThat(rejected("coordinates_invalid")).isEqualTo(1.0);
    }

    @Test
    void declaresInventoryOnlyUpsertCapabilities() {
        assertThat(adapter.sourceKey()).isEqualTo("kayseri-bb-otoparklar");
        assertThat(adapter.providerId()).isEqualTo(ParkingDataProviderId.KAYSERI);
        assertThat(adapter.capabilities()).containsExactly(ProviderCapability.FACILITY_INVENTORY);
        assertThat(adapter.capabilities()).doesNotContain(ProviderCapability.LIVE_OCCUPANCY);
        assertThat(adapter.reconciliationMode()).isEqualTo(ReconciliationMode.UPSERT_ONLY);
    }

    @Test
    void normalizesGeoJsonFlatRowsWithTurkishUtf8AndRejectsBadCoords() throws Exception {
        JsonNode geojson = mapper.readTree(getClass().getResourceAsStream(
                "/fixtures/municipal/kayseri/sample-geojson.json"));
        JsonNode payload = new KayseriParkingClient(
                        Jackson2RestClientBuilder.builder(),
                        mapper,
                        new com.parkio.parking.infrastructure.config.MunicipalSourceProperties())
                .flattenFeatures(geojson);

        Instant now = Instant.parse("2026-08-12T18:00:00Z");
        var facilities = adapter.normalizeFacilities(payload, now);
        var occupancy = adapter.normalizeOccupancy(payload, now);

        assertThat(facilities).hasSize(3);
        assertThat(facilities).extracting(f -> f.externalId())
                .containsExactlyInAnyOrder("2723", "2724", "2726");
        assertThat(facilities).noneMatch(f -> "9999".equals(f.externalId()));
        assertThat(occupancy).isEmpty();

        var tacettin = facilities.stream().filter(f -> "2723".equals(f.externalId())).findFirst().orElseThrow();
        assertThat(tacettin.displayName()).isEqualTo("TACETTİN VELİ KATLI OTOPARKI");
        assertThat(tacettin.displayName()).contains("İ");
        assertThat(tacettin.capacityTotal()).isNull();
        assertThat(tacettin.facilityType()).isEqualTo(MunicipalFacilityType.UNKNOWN);
        assertThat(tacettin.latitude()).isEqualTo(38.715748);
        assertThat(tacettin.longitude()).isEqualTo(35.491699);

        var yogunburc = facilities.stream().filter(f -> "2726".equals(f.externalId())).findFirst().orElseThrow();
        assertThat(yogunburc.displayName()).isEqualTo("YOĞUNBURÇ OTOPARKI");
        assertThat(yogunburc.displayName()).contains("Ğ");
        assertThat(yogunburc.displayName()).contains("Ç");
    }

    @Test
    void skipsDuplicateIdsAndMissingIds() throws Exception {
        JsonNode payload = mapper.readTree("""
                [
                  {"CBNO":2723,"ADI":"A","lat_DD":38.72,"lon_DD":35.49},
                  {"CBNO":2723,"ADI":"Dup","lat_DD":38.72,"lon_DD":35.49},
                  {"CBNO":null,"ADI":"NoId","lat_DD":38.72,"lon_DD":35.49},
                  {"CBNO":2724,"ADI":"B","lat_DD":38.72,"lon_DD":35.49}
                ]
                """);
        var facilities = adapter.normalizeFacilities(payload, Instant.parse("2026-08-12T18:00:00Z"));
        assertThat(facilities).extracting(f -> f.externalId()).containsExactlyInAnyOrder("2723", "2724");
        assertThat(adapter.normalizeOccupancy(payload, Instant.parse("2026-08-12T18:00:00Z"))).isEmpty();
    }

    @Test
    void emptyFeedFailsContractValidation() throws Exception {
        JsonNode payload = mapper.readTree("[]");
        assertThatThrownBy(() -> adapter.validateContract(payload))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("non-empty");
    }

    @Test
    void rejectsContractMissingRequiredFields() throws Exception {
        JsonNode payload = mapper.readTree("[{\"CBNO\":\"1\",\"ADI\":\"x\"}]");
        assertThatThrownBy(() -> adapter.validateContract(payload))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("Kayseri contract");
    }

    private double rejected(String reason) {
        Counter counter = registry.find(METRIC).tag("source_key", SOURCE).tag("reason", reason).counter();
        return counter == null ? 0 : counter.count();
    }

    private static int occurrences(String text, String part) {
        return text.split(java.util.regex.Pattern.quote(part), -1).length - 1;
    }
}
