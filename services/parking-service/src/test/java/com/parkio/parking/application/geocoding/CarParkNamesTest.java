package com.parkio.parking.application.geocoding;

import static com.parkio.parking.application.geocoding.GeocodeCaller.ANONYMOUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doReturn;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.MunicipalTwins;
import com.parkio.parking.application.geocoding.CarParkNames.Found;
import com.parkio.parking.application.port.MunicipalFacilityRepository;
import com.parkio.parking.application.port.MunicipalFacilityRepository.NamedCarPark;
import com.parkio.parking.externalsource.MunicipalDisplayNamePolicy;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import com.parkio.parking.infrastructure.config.IzelmanProperties;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.config.PublicExploreProperties;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.core.io.ClassPathResource;
import org.springframework.dao.DataAccessResourceFailureException;

/** Searches by name in the car parks of the cities, with names, positions and districts of the real lists (DQ-5). */
class CarParkNamesTest {

    private static final GeocodeCaller SIGNED_IN = GeocodeCaller.signedIn(new UUID(0, 1));
    private static final GeocodeNear IZMIR = new GeocodeNear(38.4237, 27.1428);
    private static final GeocodeNear KADIKOY = new GeocodeNear(40.9901, 29.0290);

    private final MunicipalFacilityRepository facilities = mock(MunicipalFacilityRepository.class);
    private final MunicipalTwins twins = mock(MunicipalTwins.class);
    private final MunicipalSourceProperties municipal = new MunicipalSourceProperties();
    private final IzelmanProperties izelman = new IzelmanProperties();
    private final PublicExploreProperties explore = new PublicExploreProperties();
    private final Clock clock = mock(Clock.class);
    private Instant now = Instant.parse("2026-12-24T09:00:00Z");
    private final CarParkNames names = new CarParkNames(facilities, twins, municipal, izelman, explore, clock);

    @BeforeEach
    void theCityLists() {
        when(clock.instant()).thenAnswer(call -> now);
        when(facilities.named(anySet(), anyInt())).thenReturn(carParks());
        when(twins.reviewedCarParks(any())).thenReturn(Set.of());
    }

    @ParameterizedTest
    @MethodSource("carParks")
    void aNameTypedAsTheCardShowsItFindsItsCarParkFirst(NamedCarPark carPark) {
        Found found = names.find(carPark.name(), IZMIR, SIGNED_IN);

        assertThat(found.carParks()).isNotEmpty().hasSizeLessThanOrEqualTo(3);
        assertThat(found.carParks().get(0).facilityId()).isEqualTo(carPark.id());
    }

    /** {@code whole}: only this car park can be meant, so the place provider need not be asked. */
    @ParameterizedTest
    @CsvSource({
            "bostanli katli otopark, Bostanlı Katlı Otopark, true",
            "BOSTANLI KATLI, Bostanlı Katlı Otopark, true",
            "Bostanlı Katlı O, Bostanlı Katlı Otopark, true",
            "Bostanlı Kat, Bostanlı Katlı Otopark, false",
            "Bostanlı Katlı Otopark İzmir, Bostanlı Katlı Otopark, true",
            "ıspark cihangir katlı, Cihangir Katlı Otoparkı, true",
            "cihangir katli otoparki beyoglu, Cihangir Katlı Otoparkı, true",
            "haydarpasa katli, Haydarpaşa Katlı Otoparkı, true",
            "Hatay Katlı Pazaryeri, Hatay Katlı Pazaryeri, true",
            "Kültürpark Yeraltı Otoparkı, Kültürpark Yer Altı, true",
            "Bayrampaşa Altıntepsi Zeminaltı, Bayrampaşa Altıntepsi Zemin Altı Otoparkı, false",
            "Eski Salı Pazarı, Eski Salı Pazarı, false",
            "Yıldız Korusu, Yıldız Korusu, false",
            "Sabiha Gökçen, Sabiha Gökçen Açık Otoparkı, false",
            "Kordon 4, Kordon 4 (Batı) Yol Kenarı Otopark, false",
            "'Mustafa Kemal Sahil Bulvarı, H', 'Mustafa Kemal Sahil Bulvarı, H bloğu', false"
    })
    void findsACarParkHoweverItIsTyped(String typed, String name, boolean whole) {
        GeocodeResult carPark = names.find(typed, null, SIGNED_IN).carParks().getFirst();
        assertThat(carPark.primary()).isEqualTo(name);

        Found besideIt = names.find(typed, new GeocodeNear(carPark.lat(), carPark.lng()), SIGNED_IN);
        assertThat(besideIt.carParks()).first().isEqualTo(carPark);
        assertThat(besideIt.whole()).isEqualTo(whole);
    }

    /** One slip in a word of five letters or more: a letter too many, too few or another one, or two that swapped. */
    @ParameterizedTest
    @CsvSource({
            "Bostanlii Katlı Otopark, Bostanlı Katlı Otopark",
            "Haydarpşa Katlı Otoparkı, Haydarpaşa Katlı Otoparkı",
            "Cihangit Katlı, Cihangir Katlı Otoparkı",
            "Sabancı Kültür Merkezi, Sabanci Kültür Merekezi",
            "Smyrna Tam Otomatik, Symrna Tam Otomatik"
    })
    void oneSlipInAWordIsForgiven(String typed, String name) {
        Found found = names.find(typed, null, SIGNED_IN);

        assertThat(found.carParks()).extracting(GeocodeResult::primary).first().isEqualTo(name);
        assertThat(found.whole()).isFalse();
    }

    @Test
    void aNameWithoutASlipLeavesTheOthersOut() {
        assertThat(found("Nazar", null)).containsExactly("Mustafa Kemal Sahil Bulvarı, Nazar bloğu");
        assertThat(found("Nasar", null))
                .containsExactly("Mustafa Kemal Sahil Bulvarı, Nazar bloğu");
    }

    /** Somebody who types a quarter wants to go there, and the map shows its car parks then. */
    @ParameterizedTest
    @ValueSource(strings = {"Levent", "4. Levent", "kadikoy", "Alsancak", "Alsncak", "Karşıyaka İzmir", "Güneşli",
            "Kar", "Kadık", "Bostanl"})
    void theNameOfAQuarterAloneFindsNoCarPark(String typed) {
        assertThat(names.find(typed, null, SIGNED_IN)).isEqualTo(Found.NOTHING);
    }

    @ParameterizedTest
    @ValueSource(strings = {"otopark", "Katlı Otopark", "açık", "kat", "oto", "İSPARK", "zemin altı otoparkı",
            "Fatih Camii"})
    void wordsThatFitEveryCarParkFindNone(String typed) {
        assertThat(names.find(typed, null, SIGNED_IN)).isEqualTo(Found.NOTHING);
    }

    @Test
    void everyTypedWordCounts() {
        assertThat(found("Maçka Katlı Otopark", null)).containsExactly("Maçka Katlı Otoparkı");
        assertThat(found("Süleyman Seba Caddesi 5", null)).containsExactly("Süleyman Seba Caddesi 5");
        assertThat(found("Süleyman Seba Caddesi", null))
                .containsExactly("Süleyman Seba Caddesi 5", "Süleyman Seba Caddesi 6");
        assertThat(found("Kadıköy hastanesi", null)).isEmpty();
    }

    @Test
    void atMostThreeAndTheNearestFirst() {
        assertThat(found("Kadıköy otopark", KADIKOY)).containsExactly(
                "Kadıköy Metro Açık Otoparkı", "Kadıköy İski Açık Otoparkı",
                "Kadıköy Hasanpaşa Gazhane Katlı Otoparkı");
    }

    /** Part of a name means a car park around here; the whole name means that one, wherever it is. */
    @Test
    void aPartOfANameFindsNothingInAnotherCity() {
        assertThat(found("Metro otopark", KADIKOY)).hasSize(3);
        assertThat(found("Metro otopark", IZMIR)).isEmpty();
        assertThat(found("Kadıköy Metro Açık Otoparkı", IZMIR)).containsExactly("Kadıköy Metro Açık Otoparkı");
    }

    /** There may be one of the same name around the map that only the provider knows. */
    @Test
    void theWholeNameOfACarParkInAnotherCityStillAsksTheProvider() {
        assertThat(names.find("Göztepe Katlı Otopark", IZMIR, SIGNED_IN).whole()).isTrue();

        Found fromIstanbul = names.find("Göztepe Katlı Otopark", KADIKOY, SIGNED_IN);
        assertThat(fromIstanbul.carParks()).extracting(GeocodeResult::primary).containsExactly("Göztepe Katlı");
        assertThat(fromIstanbul.whole()).isFalse();
    }

    /** Installed phones and the web's share page send none, so the person may be in the other city. */
    @Test
    void theWholeNameWithoutAPositionStillAsksTheProvider() {
        Found fromSomewhere = names.find("Göztepe Katlı Otopark", null, SIGNED_IN);

        assertThat(fromSomewhere.carParks()).extracting(GeocodeResult::primary).containsExactly("Göztepe Katlı");
        assertThat(fromSomewhere.whole()).isFalse();
    }

    @Test
    void aCarParkSaysWhatItIsAndWhereItLies() {
        NamedCarPark haydarpasa = carParks().stream()
                .filter(carPark -> carPark.name().startsWith("Haydarpaşa")).findFirst().orElseThrow();
        assertThat(names.find("Haydarpaşa Katlı Otoparkı", null, SIGNED_IN).carParks()).containsExactly(
                new GeocodeResult("car-park:" + haydarpasa.id(), "Haydarpaşa Katlı Otoparkı, Üsküdar, İstanbul",
                        "Haydarpaşa Katlı Otoparkı", "Üsküdar, İstanbul", haydarpasa.latitude(),
                        haydarpasa.longitude(), "İstanbul", haydarpasa.id()));
        assertThat(names.find("Bostanlı Katlı Otopark", null, SIGNED_IN).carParks()).first()
                .extracting(GeocodeResult::displayName, GeocodeResult::secondary, GeocodeResult::province)
                .containsExactly("Bostanlı Katlı Otopark, İzmir", "İzmir", "İzmir");
    }

    /** The place provider's own data is OpenStreetMap, so those rows are left to it. */
    @Test
    void searchesOnlyWhatTheCallerMaySee() {
        municipal.getOsm().setPublicationEnabled(true);
        izelman.setFacilityPublicationEnabled(false);
        explore.setEnabled(true);
        explore.setAllowedSourceFamilies(List.of("IZELMAN", "OSM"));

        names.find("Pelikan", null, SIGNED_IN);
        names.find("Pelikan", null, ANONYMOUS);

        verify(facilities).named(eq(Set.of(MunicipalSourceIdentity.IZUM, MunicipalSourceIdentity.ISPARK,
                MunicipalSourceIdentity.ANPARK, MunicipalSourceIdentity.KONYA, MunicipalSourceIdentity.KAYSERI)),
                anyInt());
        verify(facilities).named(eq(Set.of(IzelmanSourceKeys.OPEN, IzelmanSourceKeys.CLOSED,
                IzelmanSourceKeys.BARRIER)), anyInt());
    }

    @Test
    void withoutAPublishedSourceNothingIsRead() {
        assertThat(names.find("Pelikan", null, ANONYMOUS)).isEqualTo(Found.NOTHING);
        verifyNoInteractions(facilities);
    }

    @Test
    void visitorsFindNoCarParkWhileExploreIsSwitchedOff() {
        explore.setEnabled(false);
        explore.setAllowedSourceFamilies(List.of("IZUM", "IZELMAN"));

        assertThat(names.find("Pelikan", null, ANONYMOUS)).isEqualTo(Found.NOTHING);
        verifyNoInteractions(facilities);
    }

    @Test
    void aCarParkThatAnotherSourceServesIsFoundOnce() {
        UUID listed = carParks().stream().filter(carPark -> carPark.name().equals("Pelikan"))
                .findFirst().orElseThrow().id();
        when(twins.reviewedCarParks(any())).thenReturn(Set.of(listed));

        assertThat(found("Pelikan", null)).isEmpty();
    }

    @Test
    void theListIsReadOnceAMinuteAndNotForEverySearch() {
        names.find("Pelikan", null, SIGNED_IN);
        now = now.plus(Duration.ofSeconds(59));
        names.find("Eski Salı Pazarı", null, SIGNED_IN);
        verify(facilities, times(1)).named(anySet(), anyInt());

        now = now.plus(Duration.ofSeconds(1));
        when(facilities.named(anySet(), anyInt())).thenReturn(List.of());
        assertThat(found("Pelikan", null)).isEmpty();
        verify(facilities, times(2)).named(anySet(), anyInt());
    }

    /** The search of places does not depend on the database, and it must stay so. */
    @Test
    void theSearchGoesOnWhenTheListCannotBeRead() {
        when(facilities.named(anySet(), anyInt())).thenThrow(new DataAccessResourceFailureException("down"));
        assertThat(names.find("Pelikan", null, SIGNED_IN)).isEqualTo(Found.NOTHING);

        now = now.plus(Duration.ofMinutes(1));
        doReturn(carParks()).when(facilities).named(anySet(), anyInt());
        assertThat(found("Pelikan", null)).containsExactly("Pelikan");

        now = now.plus(Duration.ofMinutes(1));
        when(facilities.named(anySet(), anyInt())).thenThrow(new DataAccessResourceFailureException("down"));
        assertThat(found("Pelikan", null)).containsExactly("Pelikan");
    }

    private List<String> found(String typed, GeocodeNear near) {
        return names.find(typed, near, SIGNED_IN).carParks().stream().map(GeocodeResult::primary).toList();
    }

    static List<NamedCarPark> carParks() {
        try {
            return new ClassPathResource("fixtures/municipal/car-park-names.txt")
                    .getContentAsString(StandardCharsets.UTF_8).lines()
                    .filter(line -> !line.isBlank() && !line.startsWith("#"))
                    .map(line -> line.split(" \\| ", -1))
                    .map(cells -> new NamedCarPark(
                            UUID.nameUUIDFromBytes((cells[0] + cells[2]).getBytes(StandardCharsets.UTF_8)), cells[0],
                            MunicipalDisplayNamePolicy.displayName(cells[0], cells[1], cells[2], cells[3]),
                            cells[3], Double.parseDouble(cells[4]), Double.parseDouble(cells[5])))
                    .toList();
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }
}
