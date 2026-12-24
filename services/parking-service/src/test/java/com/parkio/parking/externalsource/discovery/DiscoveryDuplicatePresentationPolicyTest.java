package com.parkio.parking.externalsource.discovery;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.entry;

import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Count;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Event;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class DiscoveryDuplicatePresentationPolicyTest {
    private final DiscoveryDuplicatePresentationPolicy policy =
            new DiscoveryDuplicatePresentationPolicy(100);

    @Test
    void strongIzumOsmDuplicateSuppressesLoser() {
        UUID izumId = UUID.fromString("00000000-0000-0000-0000-000000000001");
        UUID osmId = UUID.fromString("00000000-0000-0000-0000-000000000002");
        var izum = candidate(
                izumId, DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Konak Otoparki", "IZELMAN", "Konak Mah.", 38.42000, 27.14000, 120,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "izum");
        var osm = candidate(
                osmId, DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Konak Otoparki", "IZELMAN", "Konak Mah.", 38.42005, 27.14005, 120,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "osm");

        assertThat(policy.classify(izum, osm).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.SUPPRESS);

        var applied = policy.apply(List.of(izum, osm), 10);
        assertThat(applied.kept()).containsExactly("izum");
        assertThat(applied.suppressed()).isEqualTo(1);
        assertThat(applied.strongDuplicates()).isEqualTo(1);
    }

    @Test
    void distanceOnlyNeverSuppresses() {
        var a = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000011"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Alpha Lot", null, null, 38.42000, 27.14000, null,
                MunicipalFacilityType.UNKNOWN, MunicipalOccupancyFreshness.LIVE, "a");
        var b = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000012"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Completely Different", null, null, 38.42005, 27.14005, null,
                MunicipalFacilityType.UNKNOWN, MunicipalOccupancyFreshness.UNAVAILABLE, "b");

        assertThat(policy.classify(a, b).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.DISTANCE_ONLY);
        assertThat(policy.apply(List.of(a, b), 10).kept()).containsExactly("a", "b");
    }

    @Test
    void nameOnlyNeverSuppresses() {
        var a = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000021"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Shared Name Garage", "Op A", "Konak", 38.42000, 27.14000, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "a");
        var b = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000022"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Shared Name Garage", "Op B", "Buca", 38.50000, 27.20000, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "b");

        assertThat(policy.classify(a, b).outcome())
                .isIn(
                        DiscoveryDuplicatePresentationPolicy.Outcome.NAME_ONLY,
                        DiscoveryDuplicatePresentationPolicy.Outcome.OUTSIDE_RADIUS,
                        DiscoveryDuplicatePresentationPolicy.Outcome.HARD_CONFLICT);
        assertThat(policy.apply(List.of(a, b), 10).kept()).containsExactly("a", "b");
    }

    @Test
    void incompatibleTypesAreHardConflict() {
        var a = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000031"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42000, 27.14000, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "a");
        var b = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000032"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42005, 27.14005, 100,
                MunicipalFacilityType.ON_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "b");

        assertThat(policy.classify(a, b).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.HARD_CONFLICT);
        assertThat(policy.apply(List.of(a, b), 10).kept()).containsExactly("a", "b");
    }

    @Test
    void differentDistrictsAreBothShown() {
        var a = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000041"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Merkez Otopark", "IZELMAN", "Bornova Merkez", 38.46000, 27.22000, 80,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "a");
        var b = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000042"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Merkez Otopark", "IZELMAN", "Karsiyaka Merkez", 38.46010, 27.22010, 80,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "b");

        assertThat(policy.classify(a, b).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.HARD_CONFLICT);
        assertThat(policy.apply(List.of(a, b), 10).kept()).containsExactly("a", "b");
    }

    @Test
    void capacityHardConflictKeepsBothInComplex() {
        var a = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000051"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Forum Garage A", "Operator A", "Bayrakli Forum", 38.45500, 27.17000, 400,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "a");
        var b = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000052"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Forum Garage B", "Operator B", "Bayrakli Forum", 38.45505, 27.17005, 40,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "b");

        assertThat(policy.classify(a, b).outcome())
                .isIn(
                        DiscoveryDuplicatePresentationPolicy.Outcome.HARD_CONFLICT,
                        DiscoveryDuplicatePresentationPolicy.Outcome.INSUFFICIENT_SIGNALS,
                        DiscoveryDuplicatePresentationPolicy.Outcome.BELOW_THRESHOLD);
        assertThat(policy.apply(List.of(a, b), 10).kept()).containsExactly("a", "b");
    }

    @Test
    void winnerPrefersLiveIzumOverOsm() {
        var izumStale = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000061"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Lot", "Op", "Addr", 38.42, 27.14, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.STALE, "stale");
        var osm = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000062"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Lot", "Op", "Addr", 38.42005, 27.14005, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "osm");
        var izumLive = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000063"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Lot", "Op", "Addr", 38.42002, 27.14002, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "live");

        assertThat(DiscoveryDuplicatePresentationPolicy.selectWinner(izumStale, osm).payload())
                .isEqualTo("stale");
        assertThat(DiscoveryDuplicatePresentationPolicy.selectWinner(izumLive, osm).payload())
                .isEqualTo("live");
        assertThat(DiscoveryDuplicatePresentationPolicy.selectWinner(izumLive, izumStale).payload())
                .isEqualTo("live");
    }

    /**
     * İZELMAN runs the car parks of the municipality, and OpenStreetMap names one or the other as the operator.
     * Two car parks as both sources described them on 2026-12-24.
     */
    @Test
    void theMunicipalityIsAnotherNameOfItsOperator() {
        var konak = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000a1"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Konak Katlı Otopark", "İZELMAN A.Ş", "", 38.415959, 27.129392, 888,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "konak");
        var konakOnTheMap = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000a2"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Konak Katlı Otoparkı", "İzmir Büyükşehir Belediyesi", null, 38.415755, 27.129139, 888,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "konak-map");
        var bostanli = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000a3"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Bostanlı Katlı Otopark", "İZELMAN A.Ş", "", 38.458214, 27.099839, 254,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "bostanli");
        var bostanliOnTheMap = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000a4"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "İzmir Büyükşehir Belediyesi Otoparkı", "İzmir Büyükşehir Belediyesi", null,
                38.4582501, 27.1002687, null,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "bostanli-map");

        assertThat(policy.apply(List.of(konak, konakOnTheMap, bostanli, bostanliOnTheMap), 10).kept())
                .containsExactly("konak", "bostanli");
    }

    @Test
    void anotherOperatorIsStillAnotherCarPark() {
        var city = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000b1"),
                DiscoveryDuplicatePresentationPolicy.Family.IZELMAN,
                "BAYRAKLI MERKEZ", "İZELMAN A.Ş.", null, 38.4655, 27.1857, 60,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "city");
        var district = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000b2"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Bayraklı Belediyesi Otoparkı", "Bayraklı Belediyesi", null, 38.46552, 27.18573, 60,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "district");

        assertThat(policy.classify(city, district).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.HARD_CONFLICT);
        assertThat(policy.apply(List.of(city, district), 10).kept()).containsExactly("city", "district");
    }

    /** The list of the city has places and hours, the map has neither: its row stays. */
    @Test
    void aCarParkOfTheCityListHidesItsRowOnTheMap() {
        var listed = punta(DiscoveryDuplicatePresentationPolicy.Family.IZELMAN);
        var onTheMap = puntaOnTheMap();

        for (var order : List.of(List.of(listed, onTheMap), List.of(onTheMap, listed))) {
            var applied = policy.apply(order, 10);
            assertThat(applied.kept()).containsExactly("listed");
            assertThat(applied.counts()).containsOnly(
                    entry(new Count("IZELMAN_OSM", Event.STRONG_DUPLICATE), 1),
                    entry(new Count("IZELMAN_OSM", Event.SUPPRESSED), 1));
        }
    }

    /** İZUM and the city's lists are matched by the reviewed list alone: two stretches of a street lie 69 m apart. */
    @Test
    void izumAndTheCityListsAreNeverComparedByTheRule() {
        var listed = punta(DiscoveryDuplicatePresentationPolicy.Family.IZELMAN);
        var live = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000c3"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "ALSANCAK PUNTA", "İZELMAN A.Ş.", null, 38.4411148, 27.1457379, 550,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "live");

        assertThat(policy.classify(live, listed).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.SKIP_UNSUPPORTED_PAIR);
    }

    /** The row of the list is left out because İZUM serves its car park; the map's row of it may not take its place. */
    @Test
    void aWithheldRowStillHidesItsRowOnTheMap() {
        var listed = punta(DiscoveryDuplicatePresentationPolicy.Family.IZELMAN);
        var next = candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000c4"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Liman Otoparkı", null, null, 38.4500, 27.1500, null,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "next");

        var applied = policy.apply(List.of(listed, puntaOnTheMap(), next), Set.of(listed.id()), 1);

        assertThat(applied.kept()).containsExactly("next");
        assertThat(applied.counts()).containsEntry(new Count("IZELMAN_IZUM", Event.SUPPRESSED), 1);
    }

    private static DiscoveryDuplicatePresentationPolicy.Candidate punta(
            DiscoveryDuplicatePresentationPolicy.Family family) {
        return candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000c1"), family,
                "ALSANCAK PUNTA", "İZELMAN A.Ş.", "1475 SK NO:2", 38.4411148, 27.1457379, 550,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "listed");
    }

    private static DiscoveryDuplicatePresentationPolicy.Candidate puntaOnTheMap() {
        return candidate(
                UUID.fromString("00000000-0000-0000-0000-0000000000c2"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Alsancak Punta Katlı Otoparkı", "İzmir Büyükşehir Belediyesi", null,
                38.4410977, 27.1454491, 550,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "map");
    }

    @Test
    void osmOsmAndOtherPairsAreUnsupported() {
        var osmA = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000071"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Lot", "Op", "Addr", 38.42, 27.14, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "a");
        var osmB = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000072"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Lot", "Op", "Addr", 38.42005, 27.14005, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "b");
        var other = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000073"),
                DiscoveryDuplicatePresentationPolicy.Family.OTHER,
                "Lot", "Op", "Addr", 38.42005, 27.14005, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "c");

        assertThat(policy.classify(osmA, osmB).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.SKIP_UNSUPPORTED_PAIR);
        assertThat(policy.classify(osmA, other).outcome())
                .isEqualTo(DiscoveryDuplicatePresentationPolicy.Outcome.SKIP_UNSUPPORTED_PAIR);
    }

    @Test
    void boundedFetchLimitRespectsHardMaximum() {
        assertThat(DiscoveryDuplicatePresentationPolicy.boundedFetchLimit(50, 2, 200)).isEqualTo(100);
        assertThat(DiscoveryDuplicatePresentationPolicy.boundedFetchLimit(80, 2, 100)).isEqualTo(100);
        assertThat(DiscoveryDuplicatePresentationPolicy.boundedFetchLimit(10, 2, 200)).isEqualTo(20);
    }

    @Test
    void suppressionHappensBeforeFinalLimitAndRefills() {
        UUID izum = UUID.fromString("00000000-0000-0000-0000-000000000081");
        UUID osmDup = UUID.fromString("00000000-0000-0000-0000-000000000082");
        UUID third = UUID.fromString("00000000-0000-0000-0000-000000000083");
        var a = candidate(
                izum, DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42000, 27.14000, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "izum");
        var b = candidate(
                osmDup, DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42005, 27.14005, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "osm");
        var c = candidate(
                third, DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Unrelated Lot", "Other Op", "Buca", 38.42100, 27.14100, 50,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "third");

        var applied = policy.apply(List.of(a, b, c), 2);
        assertThat(applied.kept()).containsExactly("izum", "third");
        assertThat(applied.suppressed()).isEqualTo(1);
    }

    @Test
    void twoOsmPinsOfOneIzumCarParkAreSuppressedFromEverySide() {
        var x = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000091"),
                DiscoveryDuplicatePresentationPolicy.Family.IZUM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42000, 27.14000, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.LIVE, "x");
        var a = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000092"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42005, 27.14005, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "a");
        var b = candidate(
                UUID.fromString("00000000-0000-0000-0000-000000000093"),
                DiscoveryDuplicatePresentationPolicy.Family.OSM,
                "Konak Otoparki", "IZELMAN", "Konak", 38.42010, 27.14010, 100,
                MunicipalFacilityType.OFF_STREET, MunicipalOccupancyFreshness.UNAVAILABLE, "b");

        for (var order : List.of(List.of(x, a, b), List.of(a, x, b), List.of(a, b, x))) {
            var applied = policy.apply(order, 10);
            assertThat(applied.kept()).containsExactly("x");
            assertThat(applied.suppressed()).isEqualTo(2);
            assertThat(applied.strongDuplicates()).isEqualTo(2);
        }
    }

    private static DiscoveryDuplicatePresentationPolicy.Candidate candidate(
            UUID id,
            DiscoveryDuplicatePresentationPolicy.Family family,
            String name,
            String operator,
            String address,
            double lat,
            double lng,
            Integer capacity,
            MunicipalFacilityType type,
            MunicipalOccupancyFreshness freshness,
            String payload) {
        return new DiscoveryDuplicatePresentationPolicy.Candidate(
                id,
                family,
                name,
                operator,
                address,
                lat,
                lng,
                capacity,
                type,
                MunicipalAccessClassification.PUBLIC,
                freshness,
                payload);
    }
}
