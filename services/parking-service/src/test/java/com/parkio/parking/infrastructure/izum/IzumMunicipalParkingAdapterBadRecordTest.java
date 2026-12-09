package com.parkio.parking.infrastructure.izum;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.parkio.parking.externalsource.NormalizedMunicipalFacility;
import com.parkio.parking.externalsource.NormalizedMunicipalOccupancy;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.time.Instant;
import java.util.List;
import org.junit.jupiter.api.Test;

/** One bad record costs the feed that record only: the others are still normalized. */
class IzumMunicipalParkingAdapterBadRecordTest {
    private static final Instant FETCHED_AT = Instant.parse("2026-12-01T08:00:00Z");
    private final ObjectMapper mapper = new ObjectMapper();
    private final IzumMunicipalParkingAdapter adapter = new IzumMunicipalParkingAdapter(
            null, mapper, new IzumRecordValidator(), new IzumNormalizer(mapper),
            new IzumStatusObserver(new SimpleMeterRegistry()));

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
    void aRecordPlacedOutsideTurkeyIsDropped() throws IOException {
        ArrayNode payload = fixture();
        int records = payload.size();
        ((ObjectNode) payload.get(0)).put("lat", 0.0).put("lng", 0.0);
        ObjectNode swapped = (ObjectNode) payload.get(1);
        double lat = swapped.get("lat").asDouble();
        swapped.put("lat", swapped.get("lng").asDouble()).put("lng", lat);

        assertThat(adapter.normalizeFacilities(payload, FETCHED_AT)).hasSize(records - 2);
    }

    private ArrayNode fixture() throws IOException {
        return (ArrayNode) mapper.readTree(
                getClass().getResourceAsStream("/fixtures/municipal/izum/otoparklar-sample.json"));
    }
}
