package com.parkio.parking.application.geocoding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

/** The near point (#811): both coordinates or neither, finite and in range, rounded to about 1 km. */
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
    void rangeEdgesAreAccepted() {
        assertThat(new GeocodeNear(-90.0, -180.0)).isNotNull();
        assertThat(new GeocodeNear(90.0, 180.0)).isNotNull();
    }

    @ParameterizedTest
    @CsvSource({
            "38.4189, 27.1287, 38.42, 27.13",
            "38.4249, 27.1349, 38.42, 27.13",
            "-33.8688, 151.2093, -33.87, 151.21",
            "89.996, 179.996, 90.0, 180.0",
            "-0.004, -0.004, 0.0, 0.0"
    })
    void roundsToTwoDecimals(double lat, double lng, double roundedLat, double roundedLng) {
        GeocodeNear rounded = new GeocodeNear(lat, lng).rounded();

        assertThat(rounded.lat()).isEqualTo(roundedLat);
        assertThat(rounded.lng()).isEqualTo(roundedLng);
        // Never -0.0, so points either side of zero land in one cache entry.
        assertThat(Double.doubleToRawLongBits(rounded.lat())).isNotEqualTo(Double.doubleToRawLongBits(-0.0));
    }
}
