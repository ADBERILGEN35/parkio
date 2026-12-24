package com.parkio.parking.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalTwinRepository;
import com.parkio.parking.application.port.RoadsideDiscoveryQueryPort;
import com.parkio.parking.externalsource.MunicipalAccessClassification;
import com.parkio.parking.externalsource.MunicipalFacilityType;
import com.parkio.parking.externalsource.MunicipalHoursAndFees;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalOpenState;
import com.parkio.parking.externalsource.MunicipalOpeningHours;
import com.parkio.parking.externalsource.MunicipalSourceFacts;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import java.time.Clock;
import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class MunicipalFacilityQueryServiceTest {
    private static final UUID STREET = UUID.fromString("00000000-0000-0000-0000-00000000abcd");

    private final RoadsideDiscoveryQueryPort streets = mock(RoadsideDiscoveryQueryPort.class);

    /** PG-23: the lists show the street, so its id must not lead to "not found". */
    @Test
    void aPublishedStreetHasADetail() {
        when(streets.published(STREET)).thenReturn(Optional.of(liman3()));

        var street = streetsPublished(true).findStreet(STREET).orElseThrow();

        assertThat(street).isEqualTo(new MunicipalFacilityQueryService.FacilityView(
                STREET, "Liman - 3", "İZELMAN A.Ş.", MunicipalFacilityType.ON_STREET, "Atatürk Caddesi",
                38.438, 27.142, 10, null, null, MunicipalOccupancyFreshness.UNAVAILABLE,
                "İzmir Metropolitan Municipality / İZELMAN A.Ş.", "İZELMAN roadside", null, null,
                MunicipalAccessClassification.UNKNOWN,
                new MunicipalSourceFacts(null, LocalDate.parse("2022-11-25"), new MunicipalHoursAndFees(
                        new MunicipalOpeningHours("07:00", "21:00"), false, null, null))));
    }

    @Test
    void theSwitchThatHidesTheStreetsFromTheListsHidesTheirDetailToo() {
        when(streets.published(STREET)).thenReturn(Optional.of(liman3()));

        assertThat(streetsPublished(false).findStreet(STREET)).isEmpty();
    }

    @Test
    void anUnknownStreetHasNoDetail() {
        when(streets.published(STREET)).thenReturn(Optional.empty());

        assertThat(streetsPublished(true).findStreet(STREET)).isEmpty();
    }

    private MunicipalFacilityQueryService streetsPublished(boolean published) {
        IzelmanProperties izelman = new IzelmanProperties();
        izelman.setRoadsidePublicationEnabled(published);
        return service(mock(MunicipalFacilityRepository.class), mock(MunicipalOccupancySnapshotRepository.class),
                new MunicipalSourceProperties(), izelman);
    }

    private static RoadsideDiscoveryQueryPort.RoadsideSegment liman3() {
        return new RoadsideDiscoveryQueryPort.RoadsideSegment(
                STREET, "LİMAN -3", "Atatürk Caddesi", 38.438, 27.142, 10, Instant.parse("2022-11-25T00:00:00Z"),
                "{\"opens\":\"07:00\",\"closes\":\"21:00\"}");
    }

    @Test
    void staleOccupancyNeverExposesAvailableSpaces() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Facility", "IZELMAN", "IZUM",
                MunicipalFacilityQueryService.IZUM_ATTRIBUTION,
                MunicipalSourceIdentity.IZUM, Set.of(MunicipalSourceIdentity.IZUM));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        100, 60, 40, Instant.parse("2026-07-30T05:00:00Z"), null, true)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        var result = service.findById(id).orElseThrow();

        assertThat(result.freshness()).isEqualTo(MunicipalOccupancyFreshness.STALE);
        assertThat(result.availableSpaces()).isNull();
        assertThat(result.capacityTotal()).isEqualTo(100);
    }

    @Test
    void closedOrCountLessIzumReadingsAreUnavailableWithoutSpaces() {
        // CL-F22 (d): fresh readings, so only the stored status or the missing free count decide.
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Live lot", "IZELMAN A.S.", "IZELMAN A.S.",
                MunicipalFacilityQueryService.IZUM_ATTRIBUTION,
                MunicipalSourceIdentity.IZUM, Set.of(MunicipalSourceIdentity.IZUM));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        100, 20, 80, Instant.parse("2026-07-30T05:59:50Z"), null, true, false)));
        var closed = service.findById(id).orElseThrow();
        assertThat(closed.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(closed.availableSpaces()).isNull();
        assertThat(closed.occupiedSpaces()).isNull();
        assertThat(closed.capacityTotal()).isEqualTo(100);

        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        null, 20, null, Instant.parse("2026-07-30T05:59:50Z"), null, true)));
        var noFreeCount = service.findById(id).orElseThrow();
        assertThat(noFreeCount.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(noFreeCount.availableSpaces()).isNull();
    }

    @Test
    void izumAttributionContainingIzelmanDoesNotHideFacility() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Live lot", "IZELMAN A.S.", "IZELMAN A.S.",
                MunicipalFacilityQueryService.IZUM_ATTRIBUTION,
                MunicipalSourceIdentity.IZUM, Set.of(MunicipalSourceIdentity.IZUM));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(facility));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        100, 20, 80, Instant.parse("2026-07-30T05:59:50Z"), null, true)));

        var izelman = new IzelmanProperties();
        izelman.setFacilityPublicationEnabled(false);
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), izelman);

        assertThat(service.nearby(38.4, 27.1, 1000, 10)).hasSize(1);
        var view = service.findById(id).orElseThrow();
        assertThat(view.availableSpaces()).isEqualTo(80);
        assertThat(view.occupiedSpaces()).isEqualTo(20);
        assertThat(view.attribution()).contains("IZELMAN");
        assertThat(view.sourceLabel()).isEqualTo(MunicipalFacilityQueryService.IZUM_SOURCE_LABEL);
    }

    @Test
    void izumPublisherTextWithIzelmanWordingStillUsesStableIzumIdentity() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Live lot", "provider", "Some IZELMAN wording in label",
                "unrelated",
                MunicipalSourceIdentity.IZUM, Set.of(MunicipalSourceIdentity.IZUM));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.empty());

        var izelman = new IzelmanProperties();
        izelman.setFacilityPublicationEnabled(false);
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), izelman);

        assertThat(service.findById(id)).isPresent();
    }

    @Test
    void osmFacilitiesHiddenWhenPublicationDisabled() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var osm = facility(
                id, "OSM lot", null, "OpenStreetMap contributors / Geofabrik GmbH",
                "OpenStreetMap contributors",
                MunicipalSourceIdentity.OSM, Set.of(MunicipalSourceIdentity.OSM));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(osm));
        when(facilities.findById(id)).thenReturn(Optional.of(osm));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.empty());

        var props = new MunicipalSourceProperties();
        props.getOsm().setPublicationEnabled(false);
        var service = service(facilities, snapshots, props, new IzelmanProperties());

        assertThat(service.nearby(38.4, 27.1, 1000, 10)).isEmpty();
        assertThat(service.findById(id)).isEmpty();

        props.getOsm().setPublicationEnabled(true);
        assertThat(service.nearby(38.4, 27.1, 1000, 10)).hasSize(1);
        assertThat(service.findById(id)).isPresent();
        assertThat(service.findById(id).orElseThrow().availableSpaces()).isNull();
        assertThat(service.findById(id).orElseThrow().freshness())
                .isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
    }

    @Test
    void osmUnaffectedByIzelmanPublicationFlag() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var osm = facility(
                id, "OSM lot", null, "OpenStreetMap contributors / Geofabrik GmbH",
                "OpenStreetMap contributors",
                MunicipalSourceIdentity.OSM, Set.of(MunicipalSourceIdentity.OSM));
        when(facilities.findById(id)).thenReturn(Optional.of(osm));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.empty());

        var props = new MunicipalSourceProperties();
        props.getOsm().setPublicationEnabled(true);
        var izelman = new IzelmanProperties();
        izelman.setFacilityPublicationEnabled(false);
        var service = service(facilities, snapshots, props, izelman);

        assertThat(service.findById(id)).isPresent();
        assertThat(service.findById(id).orElseThrow().availableSpaces()).isNull();
    }

    @Test
    void izelmanFacilitiesHiddenWhenPublicationDisabledAndNeverExposeOccupancy() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var izelmanFacility = facility(
                id, "IZELMAN lot", "IZELMAN A.S.", "IZELMAN A.S.",
                "Izmir Metropolitan Municipality / IZELMAN A.S.",
                IzelmanSourceKeys.OPEN, Set.of(IzelmanSourceKeys.OPEN));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(izelmanFacility));
        when(facilities.findById(id)).thenReturn(Optional.of(izelmanFacility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        80, 10, 70, Instant.parse("2026-07-30T05:00:00Z"), null, true)));

        var izelmanProps = new IzelmanProperties();
        izelmanProps.setFacilityPublicationEnabled(false);
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), izelmanProps);
        assertThat(service.nearby(38.4, 27.1, 1000, 10)).isEmpty();
        assertThat(service.findById(id)).isEmpty();

        izelmanProps.setFacilityPublicationEnabled(true);
        var view = service.findById(id).orElseThrow();
        assertThat(view.availableSpaces()).isNull();
        assertThat(view.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
    }

    @Test
    void multiSourceIzumPlusIzelmanRemainsVisibleWithLiveOccupancyWhenIzelmanGated() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Shared lot", "IZELMAN A.S.", "IZELMAN A.S.",
                "Izmir Metropolitan Municipality / IZELMAN A.S.",
                IzelmanSourceKeys.OPEN,
                Set.of(MunicipalSourceIdentity.IZUM, IzelmanSourceKeys.OPEN));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, Instant.parse("2026-07-30T05:59:50Z"), null, true)));

        var izelman = new IzelmanProperties();
        izelman.setFacilityPublicationEnabled(false);
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), izelman);

        var view = service.findById(id).orElseThrow();
        assertThat(view.availableSpaces()).isEqualTo(90);
        assertThat(view.freshness()).isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(view.sourceLabel()).isEqualTo(MunicipalFacilityQueryService.IZUM_SOURCE_LABEL);
        assertThat(view.attribution()).contains("IZELMAN");
        assertThat(view.capacityTotal()).isEqualTo(120);
    }

    @Test
    void multiSourceOsmPlusIzelmanRemainsVisibleThroughOsmWhenIzelmanGated() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Shared OSM", "IZELMAN A.S.", "IZELMAN A.S.",
                "Izmir Metropolitan Municipality / IZELMAN A.S.",
                IzelmanSourceKeys.CLOSED,
                Set.of(MunicipalSourceIdentity.OSM, IzelmanSourceKeys.CLOSED));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.empty());

        var props = new MunicipalSourceProperties();
        props.getOsm().setPublicationEnabled(true);
        var izelman = new IzelmanProperties();
        izelman.setFacilityPublicationEnabled(false);
        var service = service(facilities, snapshots, props, izelman);

        var view = service.findById(id).orElseThrow();
        assertThat(view.availableSpaces()).isNull();
        assertThat(view.sourceLabel()).isEqualTo(MunicipalFacilityQueryService.OSM_SOURCE_LABEL);
        assertThat(view.attribution()).doesNotContain("IZELMAN A.S.");
    }

    @Test
    void sourceDisplayLabelRenameDoesNotChangePublicationDecision() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = facility(
                id, "Renamed publisher facility", "x", "TOTALLY DIFFERENT LABEL",
                "also different attribution without OSM marker",
                MunicipalSourceIdentity.OSM, Set.of(MunicipalSourceIdentity.OSM));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.empty());

        var props = new MunicipalSourceProperties();
        props.getOsm().setPublicationEnabled(false);
        assertThat(service(facilities, snapshots, props, new IzelmanProperties()).findById(id)).isEmpty();

        props.getOsm().setPublicationEnabled(true);
        assertThat(service(facilities, snapshots, props, new IzelmanProperties()).findById(id)).isPresent();
    }

    @Test
    void closedIsparkOmitsOccupancyOnAuthenticatedFindAndNearby() {
        UUID id = UUID.fromString("81279bd3-5c60-42a1-81bc-8255e22a1a48");
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var closed = facility(
                id, "Avcılar İdo", "İSPARK", MunicipalFacilityQueryService.ISPARK_SOURCE_LABEL,
                MunicipalFacilityQueryService.ISPARK_ATTRIBUTION,
                MunicipalSourceIdentity.ISPARK, Set.of(MunicipalSourceIdentity.ISPARK),
                "{\"isOpen\":0,\"district\":\"AVCILAR\"}");
        when(facilities.findById(id)).thenReturn(Optional.of(closed));
        when(facilities.nearby(eq(40.9712), eq(28.7185), eq(1000), eq(10), anySet())).thenReturn(List.of(closed));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        var byId = service.findById(id).orElseThrow();
        var nearby = service.nearby(40.9712, 28.7185, 1000, 10);

        assertThat(nearby).extracting(MunicipalFacilityQueryService.FacilityView::id).containsExactly(id);
        assertThat(byId.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(byId.availableSpaces()).isNull();
        assertThat(byId.occupiedSpaces()).isNull();
        assertThat(byId.capacityTotal()).isEqualTo(270);
        assertThat(nearby.getFirst().availableSpaces()).isNull();
        assertThat(nearby.getFirst().freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
    }

    /** DQ-1: the list and the detail say the same, and only while the reading is younger than 900 s. */
    @ParameterizedTest
    @CsvSource({
        "0,  60, CLOSED, UNAVAILABLE",
        "0, 899, CLOSED, UNAVAILABLE",
        "0, 900,       , STALE",
        "1,  60, OPEN,   LIVE",
        "1, 960,       , STALE",
        "7,  60,       , UNAVAILABLE",
        "7, 960,       , STALE",
    })
    void isparkOpenStateHoldsOnlyWhileTheReadingIsYoung(
            int isOpen, long readSecondsAgo, MunicipalOpenState state, MunicipalOccupancyFreshness freshness) {
        assertOpenState(MunicipalSourceIdentity.ISPARK, "{\"isOpen\":" + isOpen + "}",
                readSecondsAgo, true, state, freshness);
    }

    @Test
    void aCarParkFromACityListCarriesTheDayOfTheList() {
        IzelmanProperties published = new IzelmanProperties();
        published.setFacilityPublicationEnabled(true);

        assertThat(listDateOf(Set.of(IzelmanSourceKeys.CLOSED), IzelmanSourceKeys.CLOSED, published))
                .isEqualTo(LocalDate.parse("2022-11-25"));
    }

    /** The row is shown for its OpenStreetMap link; İZELMAN's part of it is not published. */
    @Test
    void anUnpublishedCityListLeavesNoDate() {
        assertThat(listDateOf(Set.of(IzelmanSourceKeys.CLOSED, MunicipalSourceIdentity.OSM),
                IzelmanSourceKeys.CLOSED, new IzelmanProperties())).isNull();
    }

    @Test
    void aLiveCarParkHasNoListDate() {
        assertThat(listDateOf(Set.of(MunicipalSourceIdentity.IZUM), MunicipalSourceIdentity.IZUM,
                new IzelmanProperties())).isNull();
    }

    private LocalDate listDateOf(Set<String> linked, String recordKey, IzelmanProperties izelman) {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        MunicipalSourceProperties municipal = new MunicipalSourceProperties();
        municipal.getOsm().setPublicationEnabled(true);
        when(facilities.findById(id)).thenReturn(Optional.of(new MunicipalFacilityRepository.Facility(
                id, "BOSTANLI KATLI", "İZELMAN A.Ş.", MunicipalFacilityType.OFF_STREET, "", 38.4, 27.1,
                254, false, false, "label", "attribution", 300, 900, recordKey, linked,
                MunicipalAccessClassification.PUBLIC, null,
                new MunicipalFacilityRepository.SourceRecord(
                        recordKey, "id", "{}", Instant.parse("2022-11-25T00:00:00Z")))));
        return service(facilities, mock(MunicipalOccupancySnapshotRepository.class), municipal, izelman)
                .findById(id).orElseThrow().facts().listDate();
    }

    /** What the city writes about a car park is no reading: a list and an old answer keep it. */
    @Test
    void theHoursAndFeesOfThePublishedRecordAreSent() {
        IzelmanProperties published = new IzelmanProperties();
        published.setFacilityPublicationEnabled(true);

        assertThat(hoursAndFeesOf(Set.of(MunicipalSourceIdentity.ISPARK), MunicipalSourceIdentity.ISPARK,
                "{\"isOpen\":1,\"workHours\":\"24 Saat\",\"freeTimeMinutes\":15}", new IzelmanProperties()))
                .isEqualTo(new MunicipalHoursAndFees(null, true, null, 15));
        assertThat(hoursAndFeesOf(Set.of(MunicipalSourceIdentity.IZUM), MunicipalSourceIdentity.IZUM,
                "{\"status\":\"Opened\",\"nonstop\":true,\"isPaid\":false}", new IzelmanProperties()))
                .isEqualTo(new MunicipalHoursAndFees(null, true, false, null));
        assertThat(hoursAndFeesOf(Set.of(IzelmanSourceKeys.CLOSED), IzelmanSourceKeys.CLOSED,
                CITY_LIST_HOURS, published))
                .isEqualTo(new MunicipalHoursAndFees(
                        new MunicipalOpeningHours("07:00", "23:00"), false, null, null));
    }

    @Test
    void aCarParkThatTheCityLastCalledClosedIsNotOpenAroundTheClock() {
        assertThat(hoursAndFeesOf(Set.of(MunicipalSourceIdentity.ISPARK), MunicipalSourceIdentity.ISPARK,
                "{\"isOpen\":0,\"workHours\":\"24 Saat\",\"freeTimeMinutes\":15}", new IzelmanProperties()))
                .isEqualTo(new MunicipalHoursAndFees(null, null, null, 15));
        assertThat(hoursAndFeesOf(Set.of(MunicipalSourceIdentity.IZUM), MunicipalSourceIdentity.IZUM,
                "{\"status\":\"Closed\",\"nonstop\":true,\"isPaid\":false}", new IzelmanProperties()))
                .isEqualTo(new MunicipalHoursAndFees(null, null, false, null));
    }

    @Test
    void anUnpublishedCityListLeavesNoHours() {
        assertThat(hoursAndFeesOf(Set.of(IzelmanSourceKeys.CLOSED, MunicipalSourceIdentity.OSM),
                IzelmanSourceKeys.CLOSED, CITY_LIST_HOURS, new IzelmanProperties()))
                .isEqualTo(MunicipalHoursAndFees.NONE);
    }

    /** The hours of one list are not those of another. */
    @Test
    void hoursAreOnlyThoseOfTheAskedSource() {
        var row = rowOf(Set.of(IzelmanSourceKeys.CLOSED, IzelmanSourceKeys.OPEN), IzelmanSourceKeys.CLOSED,
                CITY_LIST_HOURS);

        assertThat(row.hoursAndFeesOf(IzelmanSourceKeys.CLOSED).openingHours()).isNotNull();
        assertThat(row.hoursAndFeesOf(IzelmanSourceKeys.OPEN)).isEqualTo(MunicipalHoursAndFees.NONE);
    }

    private static final String CITY_LIST_HOURS = "{\"openingTime\":\"07:00\",\"closingTime\":\"23:00\"}";

    private static MunicipalFacilityRepository.Facility rowOf(Set<String> linked, String recordKey, String metadata) {
        return new MunicipalFacilityRepository.Facility(
                UUID.randomUUID(), "BOSTANLI KATLI", "İZELMAN A.Ş.", MunicipalFacilityType.OFF_STREET, "", 38.4, 27.1,
                254, false, false, "label", "attribution", 300, 900, recordKey, linked,
                MunicipalAccessClassification.PUBLIC, null,
                new MunicipalFacilityRepository.SourceRecord(recordKey, "id", metadata, null));
    }

    private MunicipalHoursAndFees hoursAndFeesOf(
            Set<String> linked, String recordKey, String metadata, IzelmanProperties izelman) {
        var facilities = mock(MunicipalFacilityRepository.class);
        MunicipalSourceProperties municipal = new MunicipalSourceProperties();
        municipal.getOsm().setPublicationEnabled(true);
        var row = rowOf(linked, recordKey, metadata);
        UUID id = row.id();
        when(facilities.findById(id)).thenReturn(Optional.of(row));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(row));
        var service = service(facilities, mock(MunicipalOccupancySnapshotRepository.class), municipal, izelman);

        var detail = service.findById(id).orElseThrow().facts().hoursAndFees();
        assertThat(service.nearby(38.4, 27.1, 1000, 10).getFirst().facts().hoursAndFees()).isEqualTo(detail);
        return detail;
    }

    @Test
    void theNamesOfTheAnswersAreWrittenForPeople() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var row = new MunicipalFacilityRepository.Facility(
                id, "14 Plevne Bul. Yol Kenarı Otopark", "İZELMAN A.Ş", MunicipalFacilityType.ON_STREET, "",
                38.4, 27.1, 110, false, false, "label", "attribution", 300, 900,
                MunicipalSourceIdentity.IZUM, Set.of(MunicipalSourceIdentity.IZUM),
                MunicipalAccessClassification.PUBLIC, null,
                new MunicipalFacilityRepository.SourceRecord(
                        MunicipalSourceIdentity.IZUM, "NEDAP-TR-IZM-014", "{}", null));
        when(facilities.findById(id)).thenReturn(Optional.of(row));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(row));
        var service = service(facilities, mock(MunicipalOccupancySnapshotRepository.class),
                new MunicipalSourceProperties(), new IzelmanProperties());

        assertThat(service.findById(id).orElseThrow().displayName()).isEqualTo("Plevne Bul. Yol Kenarı Otopark");
        assertThat(service.nearby(38.4, 27.1, 1000, 10))
                .extracting(MunicipalFacilityQueryService.FacilityView::displayName)
                .containsExactly("Plevne Bul. Yol Kenarı Otopark");
    }

    /** An earlier import stored every car park of this list as open to everybody, also the one for subscribers. */
    @ParameterizedTest
    @CsvSource({
        "izelman-closed-parking-facilities, SUSUZDEDE PARKI ALTI — ABONE OTOPARKI, PUBLIC,     RESTRICTED",
        "izelman-closed-parking-facilities, SUSUZDEDE PARKI ALTI,                  PUBLIC,     PUBLIC",
        "izelman-closed-parking-facilities, ABONE OTOPARKI,                        RESIDENTS,  RESIDENTS",
        "izelman-closed-parking-facilities, ABONE OTOPARKI,                        ,           UNKNOWN",
        "izmir-izum-otoparklar,             ABONE OTOPARKI,                        PUBLIC,     PUBLIC",
    })
    void aCarParkForSubscribersIsNotShownAsOpenToEverybody(
            String sourceKey, String address, MunicipalAccessClassification stored,
            MunicipalAccessClassification shown) {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        IzelmanProperties published = new IzelmanProperties();
        published.setFacilityPublicationEnabled(true);
        // The source of the row's values decides; a caller that does not load it leaves the first source.
        for (boolean recordLoaded : new boolean[] {true, false}) {
            var row = new MunicipalFacilityRepository.Facility(
                    id, "GÖZTEPE KATLI", "İZELMAN A.Ş.", MunicipalFacilityType.OFF_STREET, address, 38.4, 27.1,
                    191, false, false, "label", "attribution", 300, 900,
                    recordLoaded ? MunicipalSourceIdentity.OSM : sourceKey,
                    Set.of(sourceKey, MunicipalSourceIdentity.OSM), stored, null,
                    recordLoaded ? new MunicipalFacilityRepository.SourceRecord(sourceKey, "id", "{}", null) : null);
            when(facilities.findById(id)).thenReturn(Optional.of(row));
            when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(row));
            var service = service(facilities, mock(MunicipalOccupancySnapshotRepository.class),
                    new MunicipalSourceProperties(), published);

            assertThat(service.findById(id).orElseThrow().accessClassification()).isEqualTo(shown);
            assertThat(service.nearby(38.4, 27.1, 1000, 10))
                    .extracting(MunicipalFacilityQueryService.FacilityView::accessClassification)
                    .containsExactly(shown);
        }
    }

    @ParameterizedTest
    @CsvSource({
        "Closed,  60, false, CLOSED, UNAVAILABLE",
        "Closed, 960, false,       , STALE",
        "Opened,  60, true,  OPEN,   LIVE",
        "Opened, 960, true,        , STALE",
        "Tadilat, 60, true,        , LIVE",
    })
    void izumOpenStateHoldsOnlyWhileTheReadingIsYoung(
            String status, long readSecondsAgo, boolean available,
            MunicipalOpenState state, MunicipalOccupancyFreshness freshness) {
        assertOpenState(MunicipalSourceIdentity.IZUM, "{\"status\":\"" + status + "\"}",
                readSecondsAgo, available, state, freshness);
    }

    /** Nobody knows how old the city's word is then. */
    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "istanbul-ispark-parks | {\"isOpen\":0}",
        "istanbul-ispark-parks | {\"isOpen\":1}",
        "izmir-izum-otoparklar | {\"status\":\"Closed\"}",
        "izmir-izum-otoparklar | {\"status\":\"Opened\"}",
    })
    void aCarParkWithoutAReadingHasNoOpenState(String sourceKey, String metadata) {
        var row = rowOf(Set.of(sourceKey), sourceKey, metadata);
        var facilities = mock(MunicipalFacilityRepository.class);
        when(facilities.findById(row.id())).thenReturn(Optional.of(row));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(row));
        var service = service(facilities, mock(MunicipalOccupancySnapshotRepository.class),
                new MunicipalSourceProperties(), new IzelmanProperties());

        assertThat(service.findById(row.id()).orElseThrow().facts().openState()).isNull();
        assertThat(service.nearby(38.4, 27.1, 1000, 10).getFirst().facts().openState()).isNull();
    }

    private void assertOpenState(
            String sourceKey, String metadata, long readSecondsAgo, boolean available,
            MunicipalOpenState state, MunicipalOccupancyFreshness freshness) {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var facility = new MunicipalFacilityRepository.Facility(
                id, "Live lot", "operator", MunicipalFacilityType.OFF_STREET, "", 38.4, 27.1,
                100, false, false, "label", "attribution", 300, 900, sourceKey, Set.of(sourceKey),
                MunicipalAccessClassification.PUBLIC,
                MunicipalSourceIdentity.isIspark(sourceKey) ? metadata : null,
                new MunicipalFacilityRepository.SourceRecord(sourceKey, "id", metadata, null));
        when(facilities.findById(id)).thenReturn(Optional.of(facility));
        when(facilities.nearby(eq(38.4), eq(27.1), eq(1000), eq(10), anySet())).thenReturn(List.of(facility));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, Instant.parse("2026-07-30T06:00:00Z").minusSeconds(readSecondsAgo),
                        null, true, available)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        for (var view : List.of(
                service.findById(id).orElseThrow(), service.nearby(38.4, 27.1, 1000, 10).getFirst())) {
            assertThat(view.facts().openState()).isEqualTo(state);
            assertThat(view.freshness()).isEqualTo(freshness);
            assertThat(view.capacityTotal()).isEqualTo(270);
        }
    }

    @Test
    void openIsparkPreservesZeroAndPositiveAvailabilityOnAuthenticatedPath() {
        UUID openId = UUID.randomUUID();
        UUID zeroId = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var open = facility(
                openId, "Open lot", "İSPARK", MunicipalFacilityQueryService.ISPARK_SOURCE_LABEL,
                MunicipalFacilityQueryService.ISPARK_ATTRIBUTION,
                MunicipalSourceIdentity.ISPARK, Set.of(MunicipalSourceIdentity.ISPARK),
                "{\"isOpen\":1}");
        var zero = facility(
                zeroId, "Full lot", "İSPARK", MunicipalFacilityQueryService.ISPARK_SOURCE_LABEL,
                MunicipalFacilityQueryService.ISPARK_ATTRIBUTION,
                MunicipalSourceIdentity.ISPARK, Set.of(MunicipalSourceIdentity.ISPARK),
                "{\"isOpen\":true}");
        when(facilities.findById(openId)).thenReturn(Optional.of(open));
        when(facilities.findById(zeroId)).thenReturn(Optional.of(zero));
        when(snapshots.latestForFacility(openId)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 40, 80, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        when(snapshots.latestForFacility(zeroId)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        50, 50, 0, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        assertThat(service.findById(openId).orElseThrow().availableSpaces()).isEqualTo(80);
        assertThat(service.findById(openId).orElseThrow().freshness())
                .isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(service.findById(zeroId).orElseThrow().availableSpaces()).isZero();
        assertThat(service.findById(zeroId).orElseThrow().freshness())
                .isEqualTo(MunicipalOccupancyFreshness.LIVE);
    }

    @Test
    void unknownIsparkOpenStatusOmitsAuthenticatedOccupancyAndStaysDiscoverable() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var unknown = facility(
                id, "Unknown lot", "İSPARK", MunicipalFacilityQueryService.ISPARK_SOURCE_LABEL,
                MunicipalFacilityQueryService.ISPARK_ATTRIBUTION,
                MunicipalSourceIdentity.ISPARK, Set.of(MunicipalSourceIdentity.ISPARK),
                "{\"district\":\"AVCILAR\"}");
        when(facilities.findById(id)).thenReturn(Optional.of(unknown));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        80, 39, 41, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        var view = service.findById(id).orElseThrow();
        assertThat(view.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(view.availableSpaces()).isNull();
        assertThat(view.displayName()).isEqualTo("Unknown lot");
    }

    @Test
    void izumPlusIsparkDoesNotLetClosedIsparkHideIzumOccupancy() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var shared = facility(
                id, "Shared lot", "IZELMAN A.S.", MunicipalFacilityQueryService.IZUM_SOURCE_LABEL,
                MunicipalFacilityQueryService.IZUM_ATTRIBUTION,
                MunicipalSourceIdentity.IZUM,
                Set.of(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.ISPARK),
                "{\"isOpen\":0}");
        when(facilities.findById(id)).thenReturn(Optional.of(shared));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.of(new MunicipalOccupancySnapshotRepository.Snapshot(
                        120, 30, 90, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        var view = service.findById(id).orElseThrow();
        assertThat(view.availableSpaces()).isEqualTo(90);
        assertThat(view.freshness()).isEqualTo(MunicipalOccupancyFreshness.LIVE);
        assertThat(view.sourceLabel()).isEqualTo(MunicipalFacilityQueryService.IZUM_SOURCE_LABEL);
    }

    @Test
    void closedIsparkDoesNotPublishLatestSnapshotJustBecauseIzumIsLinked() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var shared = facility(
                id, "Shared lot", "İSPARK", MunicipalFacilityQueryService.ISPARK_SOURCE_LABEL,
                MunicipalFacilityQueryService.ISPARK_ATTRIBUTION,
                MunicipalSourceIdentity.ISPARK,
                Set.of(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.ISPARK),
                "{\"isOpen\":0}");
        when(facilities.findById(id)).thenReturn(Optional.of(shared));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        270, 7, 263, Instant.parse("2026-07-30T05:59:50Z"), 5L, true)));
        when(snapshots.latestForFacilityAndSourceKey(id, MunicipalSourceIdentity.IZUM))
                .thenReturn(Optional.empty());
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        var view = service.findById(id).orElseThrow();
        assertThat(view.freshness()).isEqualTo(MunicipalOccupancyFreshness.UNAVAILABLE);
        assertThat(view.availableSpaces()).isNull();
        assertThat(view.occupiedSpaces()).isNull();
        assertThat(view.displayName()).isEqualTo("Shared lot");
    }

    @Test
    void openIsparkStaleSuppressionRemainsIntactOnAuthenticatedPath() {
        UUID id = UUID.randomUUID();
        var facilities = mock(MunicipalFacilityRepository.class);
        var snapshots = mock(MunicipalOccupancySnapshotRepository.class);
        var open = facility(
                id, "Stale open", "İSPARK", MunicipalFacilityQueryService.ISPARK_SOURCE_LABEL,
                MunicipalFacilityQueryService.ISPARK_ATTRIBUTION,
                MunicipalSourceIdentity.ISPARK, Set.of(MunicipalSourceIdentity.ISPARK),
                "{\"isOpen\":1}");
        when(facilities.findById(id)).thenReturn(Optional.of(open));
        when(snapshots.latestForFacility(id)).thenReturn(Optional.of(
                new MunicipalOccupancySnapshotRepository.Snapshot(
                        100, 60, 40, Instant.parse("2026-07-30T05:00:00Z"), null, true)));
        var service = service(facilities, snapshots, new MunicipalSourceProperties(), new IzelmanProperties());

        var view = service.findById(id).orElseThrow();
        assertThat(view.freshness()).isEqualTo(MunicipalOccupancyFreshness.STALE);
        assertThat(view.availableSpaces()).isNull();
    }

    private static MunicipalFacilityRepository.Facility facility(
            UUID id, String name, String operator, String sourceLabel, String attribution,
            String primaryKey, Set<String> linked) {
        return facility(id, name, operator, sourceLabel, attribution, primaryKey, linked, null);
    }

    private static MunicipalFacilityRepository.Facility facility(
            UUID id, String name, String operator, String sourceLabel, String attribution,
            String primaryKey, Set<String> linked, String isparkSourceMetadataJson) {
        return new MunicipalFacilityRepository.Facility(
                id, name, operator, MunicipalFacilityType.OFF_STREET, "", 38.4, 27.1,
                100, true, true, sourceLabel, attribution, 60, 120, primaryKey, linked,
                MunicipalAccessClassification.PUBLIC, isparkSourceMetadataJson);
    }

    private MunicipalFacilityQueryService service(
            MunicipalFacilityRepository facilities,
            MunicipalOccupancySnapshotRepository snapshots,
            MunicipalSourceProperties municipal,
            IzelmanProperties izelman) {
        // Isolate non-discovery tests from DATA-WP-12 Java field default-on.
        municipal.getDiscovery().setDuplicatePresentationEnabled(false);
        wireBatchDelegation(snapshots);
        return new MunicipalFacilityQueryService(
                facilities, snapshots,
                new MunicipalTwins(mock(MunicipalTwinRepository.class), municipal.getDiscovery()),
                streets, municipal, izelman,
                Clock.fixed(Instant.parse("2026-07-30T06:00:00Z"), ZoneOffset.UTC));
    }

    /** Route F-38R batch APIs through the existing per-facility stubs. */
    private static void wireBatchDelegation(MunicipalOccupancySnapshotRepository snapshots) {
        lenient().when(snapshots.latestForFacilities(any())).thenAnswer(inv -> {
            Collection<UUID> ids = inv.getArgument(0);
            if (ids == null || ids.isEmpty()) {
                return Map.of();
            }
            Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> out = new HashMap<>();
            for (UUID id : ids) {
                Optional.ofNullable(snapshots.latestForFacility(id)).orElseGet(Optional::empty).ifPresent(s -> out.put(id, s));
            }
            return out;
        });
        lenient().when(snapshots.latestForFacilitiesAndSourceKey(any(), anyString())).thenAnswer(inv -> {
            Collection<UUID> ids = inv.getArgument(0);
            String key = inv.getArgument(1);
            if (ids == null || ids.isEmpty()) {
                return Map.of();
            }
            Map<UUID, MunicipalOccupancySnapshotRepository.Snapshot> out = new HashMap<>();
            for (UUID id : ids) {
                Optional.ofNullable(snapshots.latestForFacilityAndSourceKey(id, key)).orElseGet(Optional::empty).ifPresent(s -> out.put(id, s));
            }
            return out;
        });
    }
}
