package com.parkio.parking.externalsource;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

class MunicipalHoursAndFeesPolicyTest {

    /** On 2026-12-24 all 231 car parks of the feed had "24 Saat" or two times, the first six here among them. */
    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "24 Saat                    |             | true",
        "08:00-23:00                | 08:00-23:00 | false",
        "07:00-01:00                | 07:00-01:00 | false",
        "13:00-07:00                | 13:00-07:00 | false",
        "08:00-00:00                | 08:00-00:00 | false",
        "06:30-15:30                | 06:30-15:30 | false",
        "24 SAAT                    |             | true",
        "00:00-24:00                |             | true",
        "08:00 – 23:00              | 08:00-23:00 | false",
        "00:00-00:00                |             |",
        "08:00-25:00                |             |",
        "08:60-23:00                |             |",
        "8-23                       |             |",
        "08:00                      |             |",
        "Kapalı                     |             |",
        "Hafta içi 08:00-18:00      |             |",
        "08:00-18:00, Pazar kapalı  |             |",
    })
    void isparkWritesTheHoursAsText(String workHours, String hours, Boolean aroundTheClock) {
        var stated = ispark("\"workHours\":\"" + workHours + "\"");

        assertThat(stated.openingHours()).isEqualTo(hours(hours));
        assertThat(stated.aroundTheClock()).isEqualTo(aroundTheClock);
        assertThat(stated.paid()).isNull();
    }

    @ParameterizedTest
    @CsvSource({"15, 15", "0, 0", "60, 60", "-5, ", "null, ", "1.5, ", "'\"15\"', "})
    void isparkGivesTheFirstFreeMinutes(String stored, Integer minutes) {
        assertThat(ispark("\"freeTimeMinutes\":" + stored).firstFreeMinutes()).isEqualTo(minutes);
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        // the hours of monday to saturday | of sunday | nonstop | read
        "07:00 – 22:00 | 07:00 – 22:00 | false | 07:00-22:00 | false",
        "07:00 – 22:00 | 07:00 – 22:00 | null  | 07:00-22:00 | false",
        "–             | –             | true  |             | true",
        "07:00 – 22:00 | 07:00 – 22:00 | true  |             | true",
        "00:00 – 24:00 | 00:00 – 24:00 | false |             | true",
        "07:00 – 22:00 | 09:00 – 18:00 | false |             | false",
        "07:00 – 22:00 | –             | false |             | false",
        "07:00 – 22:00 | –             | null  |             | false",
        "00:00 – 24:00 | –             | null  |             | false",
        "–             | –             | false |             | false",
        "–             | –             | null  |             |",
    })
    void izumGivesTheHoursOfEachWeekday(
            String weekday, String sunday, String nonstop, String hours, Boolean aroundTheClock) {
        var stated = izum("\"nonstop\":" + nonstop + ",\"openingHours\":" + week(weekday, sunday));

        assertThat(stated.openingHours()).isEqualTo(hours(hours));
        assertThat(stated.aroundTheClock()).isEqualTo(aroundTheClock);
        assertThat(stated.firstFreeMinutes()).isNull();
    }

    /** Nobody knows whether the missing day is a day off or a gap in the feed. */
    @Test
    void aWeekWithoutOneDaySendsNoHours() {
        String sixDays = week("07:00 – 22:00", "07:00 – 22:00").replace(",\"sunday\":\"07:00 – 22:00\"", "");

        assertThat(izum("\"openingHours\":" + sixDays))
                .isEqualTo(new MunicipalHoursAndFees(null, false, null, null));
    }

    /**
     * In one night İSPARK listed 63 car parks as "24 Saat" and closed. Our server cannot read it from 01:00 to 09:00,
     * so after 15 minutes the answer no longer says "closed", and "24 hours" would stand there alone.
     */
    @ParameterizedTest
    @CsvSource({"0, ", "1, true", "7, true", "null, true"})
    void aCarParkThatIsparkLastCalledClosedIsNotOpenAroundTheClock(String isOpen, Boolean aroundTheClock) {
        assertThat(ispark("\"isOpen\":" + isOpen + ",\"workHours\":\"24 Saat\",\"freeTimeMinutes\":15"))
                .isEqualTo(new MunicipalHoursAndFees(null, aroundTheClock, null, 15));
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "Closed  | true  | –             |",
        "Closed  | false | 00:00 – 24:00 |",
        "Opened  | true  | –             | true",
        "Tadilat | true  | –             | true",
    })
    void aCarParkThatIzumLastCalledClosedIsNotOpenAroundTheClock(
            String status, String nonstop, String everyDay, Boolean aroundTheClock) {
        assertThat(izum("\"status\":\"" + status + "\",\"isPaid\":true,\"nonstop\":" + nonstop
                + ",\"openingHours\":" + week(everyDay, everyDay)))
                .isEqualTo(new MunicipalHoursAndFees(null, aroundTheClock, true, null));
    }

    /** They say when it opens again. */
    @Test
    void aClosedCarParkKeepsItsTwoTimes() {
        assertThat(ispark("\"isOpen\":0,\"workHours\":\"08:00-23:00\""))
                .isEqualTo(new MunicipalHoursAndFees(hours("08:00-23:00"), false, null, null));
        assertThat(izum("\"status\":\"Closed\",\"openingHours\":" + week("07:00 – 22:00", "07:00 – 22:00")))
                .isEqualTo(new MunicipalHoursAndFees(hours("07:00-22:00"), false, null, null));
    }

    @ParameterizedTest
    @CsvSource({"true, true", "false, false", "null, ", "'\"yes\"', ", "1, "})
    void izumSaysWhetherItCosts(String stored, Boolean paid) {
        assertThat(izum("\"isPaid\":" + stored).paid()).isEqualTo(paid);
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "00:00 | 24:00 | 1486 SK. ATATÜRK KAPALI SPOR SALONU ÖNÜ          |             | true",
        "07:00 | 23:00 | CEMAL GÜRSEL CAD.                                | 07:00-23:00 | false",
        "07:00 | 23:00 |                                                  | 07:00-23:00 | false",
        "07:00 | 23:00 | MİMAR KEMALETTİN CD. NO:7 — PAZAR GÜNLERİ KAPALI |             | false",
        "00:00 | 24:00 | 1145/1 SOKAK NO:55 — Pazar günleri kapalı        |             | false",
        "      | 23:00 | CEMAL GÜRSEL CAD.                                |             |",
        "7     | 23    | CEMAL GÜRSEL CAD.                                |             |",
    })
    void izelmanListsOneTimeOfOpeningAndOneOfClosing(
            String opens, String closes, String address, String hours, Boolean aroundTheClock) {
        String metadata = (opens == null ? "{" : "{\"openingTime\":\"" + opens + "\",")
                + "\"closingTime\":\"" + closes + "\"}";

        for (String list : new String[] {IzelmanSourceKeys.OPEN, IzelmanSourceKeys.CLOSED, IzelmanSourceKeys.BARRIER}) {
            assertThat(MunicipalHoursAndFeesPolicy.stated(list, metadata, address))
                    .isEqualTo(new MunicipalHoursAndFees(hours(hours), aroundTheClock, null, null));
        }
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "{\"opens\":\"07:00\",\"closes\":\"21:00\"} | 07:00-21:00 | false",
        "{\"opens\":\"00:00\",\"closes\":\"24:00\"} |             | true",
        "{\"opens\":\"\",\"closes\":\"\"}           |             |",
        "{}                                         |             |",
        "not json                                   |             |",
        "                                           |             |",
    })
    void aStreetHasTheHoursOfItsList(String stored, String hours, Boolean aroundTheClock) {
        assertThat(MunicipalHoursAndFeesPolicy.ofStreet(stored))
                .isEqualTo(new MunicipalHoursAndFees(hours(hours), aroundTheClock, null, null));
    }

    @ParameterizedTest
    @ValueSource(strings = {"osm-geofabrik-turkey", "ankara-anpark-otoparklar", "izelman-roadside-parking", "unknown"})
    void theOtherSourcesSayNothing(String sourceKey) {
        String everything = "{\"workHours\":\"24 Saat\",\"freeTimeMinutes\":15,\"isPaid\":true,\"nonstop\":true,"
                + "\"openingTime\":\"07:00\",\"closingTime\":\"23:00\"}";

        assertThat(MunicipalHoursAndFeesPolicy.stated(sourceKey, everything, null))
                .isEqualTo(MunicipalHoursAndFees.NONE);
    }

    @Test
    void whatCannotBeReadSaysNothing() {
        for (String key : new String[] {MunicipalSourceIdentity.ISPARK, MunicipalSourceIdentity.IZUM,
            IzelmanSourceKeys.CLOSED}) {
            for (String metadata : new String[] {null, "", "not json", "[]", "null", "{}"}) {
                assertThat(MunicipalHoursAndFeesPolicy.stated(key, metadata, null))
                        .as("%s %s", key, metadata).isEqualTo(MunicipalHoursAndFees.NONE);
            }
        }
        assertThat(MunicipalHoursAndFeesPolicy.stated(null, "{\"workHours\":\"24 Saat\"}", null))
                .isEqualTo(MunicipalHoursAndFees.NONE);
    }

    private static MunicipalHoursAndFees ispark(String member) {
        return MunicipalHoursAndFeesPolicy.stated(MunicipalSourceIdentity.ISPARK, "{" + member + "}", "KADIKÖY");
    }

    private static MunicipalHoursAndFees izum(String members) {
        return MunicipalHoursAndFeesPolicy.stated(MunicipalSourceIdentity.IZUM, "{" + members + "}", "");
    }

    private static String week(String weekday, String sunday) {
        return Stream.of("monday", "tuesday", "wednesday", "thursday", "friday", "saturday")
                .map(day -> "\"" + day + "\":\"" + weekday + "\"")
                .collect(Collectors.joining(",", "{", ",\"sunday\":\"" + sunday + "\"}"));
    }

    private static MunicipalOpeningHours hours(String fromTo) {
        return fromTo == null ? null : new MunicipalOpeningHours(fromTo.substring(0, 5), fromTo.substring(6));
    }
}
