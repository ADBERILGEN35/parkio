package com.parkio.parking.externalsource.registry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.parking.application.port.LinkCandidatePairDiscoveryPort.DiscoveredPair;
import com.parkio.parking.application.port.LinkCandidatePairDiscoveryPort.SourceRecord;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import java.util.List;
import java.util.UUID;
import java.util.function.Consumer;
import org.junit.jupiter.api.Test;

class LinkCandidateEvidenceFactoryTest {
    private final LinkCandidateEvidenceFactory factory = new LinkCandidateEvidenceFactory(new ObjectMapper());

    @Test
    void buildsConservativeEvidenceFromActiveVersionedRecords() {
        SourceRecord left = record("izmir-izum-otoparklar", "izum-1", "Konak Otopark1",
                "0zmir Belediyesi", "Atat�rk Cd 1", "{\"district\":\"Konak\"}", true);
        SourceRecord right = record("osm-geofabrik-turkey", "osm-1", "Konak Otoparki",
                "Izmir Belediyesi", "Ataturk Cd. 1", "{\"ilce\":\"konak\"}", true);
        var evidence = factory.create(new DiscoveredPair(left, right, 12.34));

        assertThat(evidence.sourceVersionA()).matches("[0-9a-f]{64}");
        assertThat(evidence.nameSimilarity()).isGreaterThan(0.9);
        assertThat(evidence.addressMatch()).isTrue();
        assertThat(evidence.districtMatch()).isTrue();
        assertThat(evidence.operatorContradiction()).isFalse();
    }

    @Test
    void rejectsInactiveOrUnversionedSourceRecords() {
        SourceRecord inactive = record("izmir-izum-otoparklar", "a", "A", "A", null, "{}", false);
        SourceRecord active = record("osm-geofabrik-turkey", "b", "B", "B", null, "{}", true);
        assertThatThrownBy(() -> factory.create(new DiscoveredPair(inactive, active, 10)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    /** A raw record hash covers everything a feed sends, İZUM's free and occupied counts among them. */
    @Test
    void theSourceVersionDoesNotChangeWithWhatTheMatcherDoesNotRead() {
        SourceRecord osm = matched("osm-geofabrik-turkey", r -> {});
        String version = versionA(matched("izmir-izum-otoparklar", r -> {}), osm);

        assertThat(versionA(matched("izmir-izum-otoparklar", r -> r.hash = "other-counts"), osm)).isEqualTo(version);
        // İZUM's capacity is the sum of its two counts, and missing without one of them.
        assertThat(versionA(matched("izmir-izum-otoparklar", r -> r.capacity = 97), osm)).isEqualTo(version);
        assertThat(versionA(matched("izmir-izum-otoparklar", r -> r.capacity = null), osm)).isEqualTo(version);
        assertThat(versionA(matched("izmir-izum-otoparklar",
                r -> r.metadata = "{\"status\":\"Closed\",\"district\":\"Konak\"}"), osm)).isEqualTo(version);
    }

    @Test
    void theSourceVersionChangesWithEverythingTheMatcherReads() {
        SourceRecord osm = matched("osm-geofabrik-turkey", r -> {});
        List<Consumer<Fields>> changes = List.of(
                r -> {},
                r -> r.name = "Alsancak Otoparki",
                r -> r.operator = "Baska Isletme",
                r -> r.type = MunicipalFacilityType.ON_STREET,
                r -> r.access = MunicipalAccessClassification.PRIVATE,
                r -> r.capacity = 10,
                r -> r.latitude = 38.4205,
                r -> r.longitude = 27.1405,
                r -> r.address = "Baska Cd. 9",
                r -> r.metadata = "{\"district\":\"Buca\"}");

        assertThat(changes.stream().map(change -> versionA(matched("izmir-izum-otoparklar", change), osm)))
                .doesNotHaveDuplicates();
    }

    private String versionA(SourceRecord a, SourceRecord b) {
        return factory.create(new DiscoveredPair(a, b, 10)).sourceVersionA();
    }

    private static final class Fields {
        String hash = "hash";
        String name = "Konak Otoparki";
        String operator = "Izmir Belediyesi";
        MunicipalFacilityType type = MunicipalFacilityType.OFF_STREET;
        MunicipalAccessClassification access = MunicipalAccessClassification.PUBLIC;
        Integer capacity = 100;
        double latitude = 38.42;
        double longitude = 27.14;
        String address = "Ataturk Cd. 1";
        String metadata = "{\"district\":\"Konak\"}";
    }

    private static SourceRecord matched(String source, Consumer<Fields> change) {
        Fields r = new Fields();
        change.accept(r);
        return new SourceRecord(
                UUID.randomUUID(), UUID.randomUUID(), source, source + "-1", r.hash, r.name, r.operator, r.type,
                r.access, r.capacity, r.latitude, r.longitude, r.address, r.metadata, true, true, "ACTIVE");
    }

    private static SourceRecord record(
            String source, String external, String name, String operator,
            String address, String metadata, boolean active) {
        return new SourceRecord(
                UUID.randomUUID(), UUID.randomUUID(), source, external, "hash", name, operator,
                MunicipalFacilityType.OFF_STREET, MunicipalAccessClassification.PUBLIC, 100,
                38.42, 27.14, address, metadata, true, active, "ACTIVE");
    }
}
