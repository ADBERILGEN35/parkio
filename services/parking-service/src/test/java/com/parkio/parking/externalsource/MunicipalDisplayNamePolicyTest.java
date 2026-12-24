package com.parkio.parking.externalsource;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.externalsource.izelman.IzelmanExternalId;
import com.parkio.parking.externalsource.izelman.IzelmanFacilityMapper;
import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.MethodSource;
import org.junit.jupiter.api.Test;
import org.springframework.core.io.ClassPathResource;

class MunicipalDisplayNamePolicyTest {

    /** Every car park and street of the city's lists of November 2022, as the city writes it and as it is shown. */
    @ParameterizedTest(name = "{1} -> {3}")
    @MethodSource("theCitysLists")
    void everyNameOfTheCitysListsIsWrittenForPeople(
            String sourceKey, String listed, String address, String shown) {
        assertThat(MunicipalDisplayNamePolicy.displayName(sourceKey, "id", listed, address)).isEqualTo(shown);
    }

    static Stream<Arguments> theCitysLists() throws IOException {
        List<String> lines = new ClassPathResource("fixtures/municipal/izelman/display-names.txt")
                .getContentAsString(StandardCharsets.UTF_8).lines()
                .filter(line -> !line.isBlank() && !line.startsWith("#")).toList();
        assertThat(lines).hasSize(99);
        return lines.stream().map(line -> line.split(" \\| ", -1))
                .map(cells -> Arguments.of(cells[0], cells[1], cells[2], cells[3]));
    }

    /** The id is built from the listed name, so the listed name is what stays stored. */
    @Test
    void aCarParkBehindABarrierGetsItsStreetAndKeepsItsId() {
        String address = "MUSTAFA KEMAL SAHİL BULVARI (99/1 SK İLE  SADIK BEY DURAĞI CİVARI )";
        var mapped = new IzelmanFacilityMapper().map(IzelmanSourceKeys.BARRIER, Map.of(
                "BLOK_ADI", "H", "ILCE", "KONAK", "ADRES_VEYA_TARIF", address,
                "ENLEM", "38.401234", "BOYLAM", "27.051234", "KAPASITE", "110"));

        assertThat(mapped.displayName()).isEqualTo("H");
        assertThat(mapped.externalId()).isEqualTo(
                IzelmanExternalId.of(IzelmanSourceKeys.BARRIER, "H", 38.401234, 27.051234, "KONAK"));
        assertThat(MunicipalDisplayNamePolicy.displayName(IzelmanSourceKeys.BARRIER, mapped.externalId(),
                mapped.displayName(), mapped.addressText())).isEqualTo("Mustafa Kemal Sahil Bulvarı, H bloğu");
        assertThat(MunicipalDisplayNamePolicy.displayName(IzelmanSourceKeys.BARRIER, "id", "H", null))
                .isEqualTo("H bloğu");
    }

    /** İZUM puts the running number of its system before the name; the same number ends the id. */
    @ParameterizedTest
    @CsvSource({
        "NEDAP-TR-IZM-004, 04 Ziya Gökalp Yol Kenarı Otopark, Ziya Gökalp Yol Kenarı Otopark",
        "NEDAP-TR-IZM-006, 06 1393 Sk. Yol Kenarı Otopark,    1393 Sk. Yol Kenarı Otopark",
        "NEDAP-TR-IZM-007, 07 26. Agustos Yol Kenarı Otopark, 26. Agustos Yol Kenarı Otopark",
        "NEDAP-TR-IZM-031, 31 Şair Eşref Bulvarı,             Şair Eşref Bulvarı",
        "CPS-TR-IZM-B2-01, Hatay Katlı Pazaryeri,             Hatay Katlı Pazaryeri",
        "NEDAP-TR-IZM-040, 1393 Sk. Yol Kenarı Otopark,       1393 Sk. Yol Kenarı Otopark",
        "CPS-TR-IZM-B2-02, 19 Mayıs Meydanı Otoparkı,         19 Mayıs Meydanı Otoparkı",
        "NEDAP-TR-IZM-019, 19,                                19",
    })
    void theRunningNumberOfIzumIsNoPartOfTheName(String externalId, String listed, String shown) {
        assertThat(MunicipalDisplayNamePolicy.displayName(
                MunicipalSourceIdentity.IZUM, externalId, listed, "")).isEqualTo(shown);
    }

    @ParameterizedTest
    @CsvSource({
        "istanbul-ispark-parks, Bayrampaşa Altıntepsi Zemin  Altı Otoparkı, "
                + "Bayrampaşa Altıntepsi Zemin Altı Otoparkı",
        "istanbul-ispark-parks, 19 Mayıs Açık, 19 Mayıs Açık",
        "istanbul-ispark-parks, 4.Levent PD Açık Otoparkı, 4.Levent PD Açık Otoparkı",
        "osm-geofabrik-turkey,  İZELMAN, İZELMAN",
        "osm-geofabrik-turkey,  metro Otoparkı, metro Otoparkı",
    })
    void otherSourcesKeepTheirWritingWithoutDoubleSpaces(String sourceKey, String listed, String shown) {
        assertThat(MunicipalDisplayNamePolicy.displayName(sourceKey, "19", listed, "ŞİŞLİ")).isEqualTo(shown);
    }

    /** İSPARK gives the district as the whole address, in capitals; the other lists give a street or nothing. */
    @ParameterizedTest
    @CsvSource(nullValues = "null", value = {
        "istanbul-ispark-parks, KADIKÖY, Kadıköy",
        "istanbul-ispark-parks, EYÜPSULTAN, Eyüpsultan",
        "istanbul-ispark-parks, ŞİŞLİ, Şişli",
        "istanbul-ispark-parks, null, null",
        "izelman-closed-parking-facilities, MİTHATPAŞA CD. NO:1087/1, null",
        "izmir-izum-otoparklar, null, null",
    })
    void onlyIsparkNamesTheDistrict(String sourceKey, String address, String district) {
        assertThat(MunicipalDisplayNamePolicy.district(sourceKey, address)).isEqualTo(district);
    }

    @Test
    void aMissingNameStaysMissing() {
        assertThat(MunicipalDisplayNamePolicy.displayName(IzelmanSourceKeys.OPEN, "id", null, null)).isNull();
    }
}
