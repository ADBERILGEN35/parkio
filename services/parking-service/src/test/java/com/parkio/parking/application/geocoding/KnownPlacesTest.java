package com.parkio.parking.application.geocoding;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** Districts and quarters that a text with a slip in it means (DQ-9). */
class KnownPlacesTest {

    @ParameterizedTest
    @CsvSource({
            "Alsncak, Alsancak",
            "Bostanlii, Bostanlı",
            "Karsıyka, Karşıyaka",
            "Mecidiyeköt, Mecidiyeköy",
            "Taksm, Taksim",
            "Kadıköt, Kadıköy",
            "Kadkıöy, Kadıköy",
            "kadikot iskele, Kadıköy iskele",
            "Moda  Kadıköt, Moda Kadıköy"
    })
    void oneSlipIsPutRight(String typed, String meant) {
        assertThat(KnownPlaces.meant(typed)).contains(meant);
    }

    /** Its lines are no answers (DQ-7), so a text with the vehicle finds nothing where the station is not mapped. */
    @ParameterizedTest
    @CsvSource({"Taksim metro, Taksim", "Kabataş tramvay, Kabataş", "Alsancak İZBAN, Alsancak", "Taksm Metro, Taksim"})
    void theVehicleIsLeftOut(String typed, String meant) {
        assertThat(KnownPlaces.meant(typed)).contains(meant);
    }

    @ParameterizedTest
    @ValueSource(strings = {
            "Kadıköy", "kadikoy", "KADIKÖY İSKELE", // nothing to put right
            "Bostansı", // Bostancı or Bostanlı
            "Bca", "Mdoa", // too short to be sure
            "Atatürk Stadyumu", "metro", "İzban", ""
    })
    void anythingElseStaysAsItIs(String typed) {
        assertThat(KnownPlaces.meant(typed)).isEmpty();
    }

    /** One slip lies between Bostancı in İstanbul and Bostanlı in İzmir. */
    @Test
    void aPlaceThatIsWrittenRightIsNotPutRightToAnother() {
        assertThat(KnownPlaces.all()).allSatisfy(place -> assertThat(KnownPlaces.meant(place)).isEmpty());
    }

    @Test
    void theListHoldsEveryDistrictOfBothCitiesOnceAndOnlySingleWords() {
        List<String> places = KnownPlaces.all();

        assertThat(places).hasSizeGreaterThan(150)
                .allMatch(place -> place.matches("\\p{Lu}\\p{Ll}{2,}"));
        assertThat(places.stream().map(FoldedText::of)).doesNotHaveDuplicates();
        assertThat(places).contains(
                "Aliağa", "Balçova", "Bayındır", "Bayraklı", "Bergama", "Beydağ", "Bornova", "Buca", "Çeşme",
                "Çiğli", "Dikili", "Foça", "Gaziemir", "Güzelbahçe", "Karabağlar", "Karaburun", "Karşıyaka",
                "Kemalpaşa", "Kınık", "Kiraz", "Konak", "Menderes", "Menemen", "Narlıdere", "Ödemiş",
                "Seferihisar", "Selçuk", "Tire", "Torbalı", "Urla");
        assertThat(places).contains(
                "Adalar", "Arnavutköy", "Ataşehir", "Avcılar", "Bağcılar", "Bahçelievler", "Bakırköy",
                "Başakşehir", "Bayrampaşa", "Beşiktaş", "Beykoz", "Beylikdüzü", "Beyoğlu", "Büyükçekmece",
                "Çatalca", "Çekmeköy", "Esenler", "Esenyurt", "Eyüpsultan", "Fatih", "Gaziosmanpaşa", "Güngören",
                "Kadıköy", "Kağıthane", "Kartal", "Küçükçekmece", "Maltepe", "Pendik", "Sancaktepe", "Sarıyer",
                "Silivri", "Sultanbeyli", "Sultangazi", "Şile", "Şişli", "Tuzla", "Ümraniye", "Üsküdar",
                "Zeytinburnu");
    }
}
