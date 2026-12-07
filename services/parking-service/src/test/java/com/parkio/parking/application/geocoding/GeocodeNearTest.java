package com.parkio.parking.application.geocoding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;

/** The near point (#811): both coordinates or neither, finite and in range, rounded to about 10 km. */
class GeocodeNearTest {

    @Test
    void noCoordinatesMeansNoNearPoint() {
        assertThat(GeocodeNear.ofNullable(null, null)).isNull();
    }

    @Test
    void bothCoordinatesMakeAPoint() {
        assertThat(GeocodeNear.ofNullable(38.4189, 27.1287)).isEqualTo(new GeocodeNear(38.4189, 27.1287));
    }

    @Test
    void oneCoordinateAloneIsRejected() {
        assertThatThrownBy(() -> GeocodeNear.ofNullable(38.42, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("together");
        assertThatThrownBy(() -> GeocodeNear.ofNullable(null, 27.14))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("together");
    }

    @ParameterizedTest
    @CsvSource({
            "90.0001, 27.14",
            "-90.0001, 27.14",
            "38.42, 180.0001",
            "38.42, -180.0001",
            "NaN, 27.14",
            "38.42, NaN",
            "Infinity, 27.14",
            "38.42, -Infinity"
    })
    void nonFiniteOrOutOfRangeCoordinatesAreRejected(double lat, double lng) {
        assertThatThrownBy(() -> new GeocodeNear(lat, lng)).isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void parsesPlainDecimalRequestParameters() {
        assertThat(GeocodeNear.parse(null, null)).isNull();
        assertThat(GeocodeNear.parse("38.4189", "27.1287")).isEqualTo(new GeocodeNear(38.4189, 27.1287));
        assertThat(GeocodeNear.parse(" -33 ", "151.2093")).isEqualTo(new GeocodeNear(-33, 151.2093));
    }

    @ParameterizedTest
    @ValueSource(strings = {"1e1", "0x1p3", "38.42d", "38.42f", "+38.42", "NaN", "Infinity", "38,42", "38.", ".5", ""})
    void parseRejectsAnythingButAPlainDecimal(String lat) {
        assertThatThrownBy(() -> GeocodeNear.parse(lat, "27.14"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("lat must be a decimal number.");
    }

    @Test
    void parseRejectsOneCoordinateAlone() {
        assertThatThrownBy(() -> GeocodeNear.parse("38.42", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("together");
    }

    @Test
    void rangeEdgesAreAccepted() {
        assertThat(new GeocodeNear(-90.0, -180.0)).isNotNull();
        assertThat(new GeocodeNear(90.0, 180.0)).isNotNull();
    }

    @ParameterizedTest
    @CsvSource({
            "38.4189, 27.1287, 38.4, 27.1",
            "38.3501, 27.0501, 38.4, 27.1",
            "38.4499, 27.1499, 38.4, 27.1",
            "-33.8688, 151.2093, -33.9, 151.2",
            "89.96, 179.96, 90.0, 180.0",
            "-0.04, -0.04, 0.0, 0.0"
    })
    void roundsToOneDecimal(double lat, double lng, double roundedLat, double roundedLng) {
        GeocodeNear rounded = new GeocodeNear(lat, lng).rounded();

        assertThat(rounded.lat()).isEqualTo(roundedLat);
        assertThat(rounded.lng()).isEqualTo(roundedLng);
        // Never -0.0, so points either side of zero land in one cache entry.
        assertThat(Double.doubleToRawLongBits(rounded.lat())).isNotEqualTo(Double.doubleToRawLongBits(-0.0));
    }
}
