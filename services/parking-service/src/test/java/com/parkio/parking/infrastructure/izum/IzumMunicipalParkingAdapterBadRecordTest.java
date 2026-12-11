package com.parkio.parking.infrastructure.izum;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import com.parkio.parking.externalsource.RejectedMunicipalRecord;
import com.parkio.parking.externalsource.schema.FeedRecords;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

/** One bad record costs the feed that record only: the others are still normalized, and it is reported. */
@ExtendWith(OutputCaptureExtension.class)
class IzumMunicipalParkingAdapterBadRecordTest {
    private static final Instant FETCHED_AT = Instant.parse("2026-12-01T08:00:00Z");
    private final ObjectMapper mapper = new ObjectMapper();
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private final IzumMunicipalParkingAdapter adapter = new IzumMunicipalParkingAdapter(
            null, mapper, new IzumRecordValidator(), new IzumNormalizer(mapper),
            new IzumStatusObserver(registry), new IzumRejectedRecordObserver(registry));

    @Test
    void aRepeatedUfidIsKeptOnceAndTheFirstRecordWins() throws IOException {
        ArrayNode payload = fixture();
        int records = payload.size();
        String ufid = payload.get(0).get("ufid").asText();
        String firstName = payload.get(0).get("name").asText();
        payload.add(((ObjectNode) payload.get(0).deepCopy()).put("name", "Second copy"));

        List<NormalizedMunicipalFacility> facilities = adapter.normalizeFacilities(payload, FETCHED_AT);
        List<NormalizedMunicipalOccupancy> occupancy = adapter.normalizeOccupancy(payload, FETCHED_AT);

        assertThat(facilities).hasSize(records)
                .filteredOn(facility -> facility.externalId().equals(ufid))
                .extracting(NormalizedMunicipalFacility::displayName).containsExactly(firstName);
        assertThat(occupancy).hasSize(records)
                .extracting(NormalizedMunicipalOccupancy::externalId).doesNotHaveDuplicates();
    }

    @Test
    void recordsWithoutAUsableNameOrIdAreDropped() throws IOException {
        ArrayNode payload = fixture();
        int records = payload.size();
        ((ObjectNode) payload.get(0)).putNull("name");
        ((ObjectNode) payload.get(1)).put("name", " ");
        ((ObjectNode) payload.get(2)).put("name", "n".repeat(513));
        ((ObjectNode) payload.get(3)).put("ufid", "u".repeat(129));

        assertThat(adapter.normalizeFacilities(payload, FETCHED_AT)).hasSize(records - 4);
        assertThat(adapter.normalizeOccupancy(payload, FETCHED_AT)).hasSize(records - 4);
    }

    @Test
    void aFirstRecordWithoutARequiredKeyIsRejectedAloneAndTheFeedIsRead() throws IOException {
        ArrayNode payload = fixture();
        int records = payload.size();
        ((ObjectNode) payload.get(0)).remove("occupancy");

        assertThat(adapter.validateContract(payload).fields()).contains("ufid", "lat", "lng", "occupancy");
        assertThat(adapter.normalizeFacilities(payload, FETCHED_AT)).hasSize(records - 1);
    }

    @Test
    void aValueThatCannotBeReadCostsThatRecordOnly() throws IOException {
        ArrayNode payload = fixture();
        int records = payload.size();
        ((ObjectNode) payload.get(1)).put("lat", "n/a");

        assertThat(adapter.normalizeFacilities(payload, FETCHED_AT)).hasSize(records - 1);
        assertThat(adapter.normalizeOccupancy(payload, FETCHED_AT)).hasSize(records - 1);
    }

    @Test
    void aRecordPlacedOutsideTurkeyIsDropped() throws IOException {
        ArrayNode payload = fixture();
        int records = payload.size();
        ((ObjectNode) payload.get(0)).put("lat", 0.0).put("lng", 0.0);
        ObjectNode swapped = (ObjectNode) payload.get(1);
        double lat = swapped.get("lat").asDouble();
        swapped.put("lat", swapped.get("lng").asDouble()).put("lng", lat);

        assertThat(adapter.normalizeFacilities(payload, FETCHED_AT)).hasSize(records - 2);
    }

    @Test
    void aRunReportsEachRejectedRecordOnceWithItsIdAndReasons(CapturedOutput output) throws IOException {
        ArrayNode payload = fixture();
        String repeated = payload.get(0).get("ufid").asText();
        payload.add(payload.get(0).deepCopy());
        String nameless = payload.get(1).get("ufid").asText();
        ((ObjectNode) payload.get(1)).putNull("name");
        String misplaced = payload.get(2).get("ufid").asText();
        String misplacedName = payload.get(2).get("name").asText();
        ((ObjectNode) payload.get(2)).put("lat", 0.0).put("lng", 0.0);

        // The passes of one sync run: its facilities twice (once to count the valid ones), its occupancy once.
        adapter.normalizeFacilities(payload, Instant.EPOCH);
        adapter.normalizeFacilities(payload, FETCHED_AT);
        adapter.normalizeOccupancy(payload, FETCHED_AT);

        assertThat(rejected("ufid_repeated")).isEqualTo(1.0);
        assertThat(rejected("name_missing")).isEqualTo(1.0);
        assertThat(rejected("latitude_invalid")).isEqualTo(1.0);
        assertThat(rejected("longitude_invalid")).isEqualTo(1.0);
        String log = output.getOut();
        assertThat(log.split("municipal_sync_record_rejected ", -1)).hasSize(3 + 1);
        assertThat(log).contains("municipal_sync_record_rejected sourceKey=izmir-izum-otoparklar ufid=\"" + nameless
                + "\" reasons=name_missing");
        assertThat(log).contains("ufid=\"" + misplaced + "\" reasons=latitude_invalid,longitude_invalid");
        assertThat(log).contains("ufid=\"" + repeated + "\" reasons=ufid_repeated");
        // The id and the reason codes only: no other field of the record reaches the log.
        assertThat(log).doesNotContain(misplacedName);
    }

    @Test
    void anUnreadableRecordIsRejectedUnderTheUfidItStillNames(CapturedOutput output) throws IOException {
        ArrayNode payload = fixture();
        String ufid = payload.get(1).get("ufid").asText();
        ((ObjectNode) payload.get(1)).put("lat", "n/a");

        adapter.normalizeOccupancy(payload, FETCHED_AT);

        assertThat(adapter.rejectedRecords(payload)).containsExactly(
                new RejectedMunicipalRecord(ufid, List.of(FeedRecords.RECORD_UNREADABLE)));
        assertThat(rejected(FeedRecords.RECORD_UNREADABLE)).isEqualTo(1.0);
        assertThat(output.getOut()).contains("ufid=\"" + ufid + "\" reasons=record_unreadable");
    }

    @Test
    void aFeedWithoutBadRecordsReportsNothing(CapturedOutput output) throws IOException {
        adapter.normalizeOccupancy(fixture(), FETCHED_AT);

        assertThat(registry.find(IzumRejectedRecordObserver.METRIC).counters()).isEmpty();
        assertThat(output.getOut()).doesNotContain("municipal_sync_record_rejected");
    }

    private double rejected(String reason) {
        Counter counter = registry.find(IzumRejectedRecordObserver.METRIC).tag("reason", reason).counter();
        return counter == null ? 0 : counter.count();
    }

    private ArrayNode fixture() throws IOException {
        return (ArrayNode) mapper.readTree(
                getClass().getResourceAsStream("/fixtures/municipal/izum/otoparklar-sample.json"));
    }
}
