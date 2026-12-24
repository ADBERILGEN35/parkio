package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.application.port.MunicipalTwinRepository.Twin;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Candidate;
import com.parkio.parking.externalsource.discovery.DiscoveryDuplicatePresentationPolicy.Family;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

class MunicipalTwinsTest {
    private static final Set<String> KEYS = Set.of(
            MunicipalSourceIdentity.IZUM, IzelmanSourceKeys.CLOSED, MunicipalSourceIdentity.OSM);
    private static final UUID LISTED = UUID.fromString("00000000-0000-0000-0000-000000000a01");
    private static final UUID STREET = UUID.fromString("00000000-0000-0000-0000-000000000a02");
    private static final UUID CITY = UUID.fromString("00000000-0000-0000-0000-000000000a03");
    private static final UUID ON_THE_MAP = UUID.fromString("00000000-0000-0000-0000-000000000a04");
    private static final UUID NEIGHBOUR = UUID.fromString("00000000-0000-0000-0000-000000000a05");
    private static final UUID SERVED = UUID.fromString("00000000-0000-0000-0000-000000000a06");

    private final MunicipalTwinRepository repository = mock(MunicipalTwinRepository.class);
    private final MunicipalSourceProperties.Discovery discovery = new MunicipalSourceProperties().getDiscovery();
    private final MunicipalTwins twins = new MunicipalTwins(repository, discovery);

    @BeforeEach
    void oneReviewedPairOneStreetAndOneCarParkThatTheMapHasToo() {
        when(repository.reviewedTwins(anyDouble(), anyDouble(), anyInt()))
                .thenReturn(List.of(new Twin(LISTED, false, SERVED), new Twin(STREET, true, SERVED)));
        when(repository.cityCarParksWithNeighbours(anyDouble(), anyDouble(), anyInt(), anyDouble(), any()))
                .thenReturn(List.of(
                        row(CITY, Family.IZELMAN, "ALSANCAK PUNTA", "İZELMAN A.Ş.", 38.4411148, 27.1457379, 550),
                        row(ON_THE_MAP, Family.OSM, "Alsancak Punta Katlı Otoparkı",
                                "İzmir Büyükşehir Belediyesi", 38.4410977, 27.1454491, 550),
                        row(NEIGHBOUR, Family.OSM, "Otopark", null, 38.4415, 27.1462, null)));
    }

    @Test
    void theListsLeaveOutReviewedRowsAndTheMapRowOfACityCarPark() {
        assertThat(twins.all(38.44, 27.14, 5_000, KEYS))
                .isEqualTo(new MunicipalTwins.Withheld(Set.of(LISTED, ON_THE_MAP), Set.of(STREET)));
        assertThat(twins.reviewed(38.44, 27.14, 5_000, KEYS))
                .isEqualTo(new MunicipalTwins.Withheld(Set.of(LISTED), Set.of(STREET)));
    }

    @Test
    void theReviewedCarParksAreKnownWithoutAPlace() {
        assertThat(twins.reviewedCarParks(KEYS)).containsExactly(LISTED);
        assertThat(twins.reviewedCarParks(Set.of(IzelmanSourceKeys.CLOSED))).isEmpty();
    }

    @Test
    void aRowOfTheListLeadsToTheCarParkThatIzumServesInstead() {
        assertThat(twins.servedInsteadOf(LISTED, KEYS)).contains(SERVED);
        assertThat(twins.servedInsteadOf(CITY, KEYS)).as("a row that the lists show").isEmpty();
        assertThat(twins.servedInsteadOf(LISTED, Set.of(IzelmanSourceKeys.CLOSED))).as("İZUM is not shown").isEmpty();
        discovery.setDuplicatePresentationEnabled(false);
        assertThat(twins.servedInsteadOf(LISTED, KEYS)).as("every row is shown").isEmpty();
    }

    @Test
    void aRowThatIzumServesTwiceLeadsToNeither() {
        when(repository.reviewedTwins(anyDouble(), anyDouble(), anyInt()))
                .thenReturn(List.of(new Twin(LISTED, false, SERVED), new Twin(LISTED, false, CITY)));

        assertThat(twins.servedInsteadOf(LISTED, KEYS)).isEmpty();
    }

    /** Where İZUM is not shown, the row of the list is the only one of its car park. */
    @Test
    void aReviewedRowStaysWhileIzumIsNotShown() {
        assertThat(twins.all(38.44, 27.14, 5_000, Set.of(IzelmanSourceKeys.CLOSED)))
                .isEqualTo(new MunicipalTwins.Withheld(Set.of(), Set.of()));
    }

    @Test
    void aPairThatIsNotSwitchedOnStays() {
        discovery.setSupportedPairs(List.of("IZUM_OSM"));
        assertThat(twins.all(38.44, 27.14, 5_000, KEYS).facilities()).containsExactly(LISTED);
    }

    @Test
    void theSwitchForDoublesBringsEveryRowBack() {
        discovery.setDuplicatePresentationEnabled(false);
        assertThat(twins.all(38.44, 27.14, 5_000, KEYS))
                .isEqualTo(new MunicipalTwins.Withheld(Set.of(), Set.of()));
        assertThat(twins.reviewed(38.44, 27.14, 5_000, KEYS))
                .isEqualTo(new MunicipalTwins.Withheld(Set.of(), Set.of()));
    }

    private static Candidate row(
            UUID id, Family family, String name, String operator, double lat, double lng, Integer capacity) {
        return new Candidate(id, family, name, operator, null, lat, lng, capacity,
                MunicipalFacilityType.OFF_STREET, MunicipalAccessClassification.PUBLIC,
                MunicipalOccupancyFreshness.UNAVAILABLE, id);
    }
}
