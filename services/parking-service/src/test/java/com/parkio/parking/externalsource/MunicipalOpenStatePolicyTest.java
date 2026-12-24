package com.parkio.parking.externalsource;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.externalsource.izelman.IzelmanSourceKeys;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class MunicipalOpenStatePolicyTest {

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "{\"isOpen\":0}       | CLOSED",
        "{\"isOpen\":\"0\"}   | CLOSED",
        "{\"isOpen\":false}   | CLOSED",
        "{\"isOpen\":1}       | OPEN",
        "{\"isOpen\":true}    | OPEN",
        "{\"isOpen\":2}       |",
        "{\"isOpen\":null}    |",
        "{\"workHours\":\"Kapalı\"} |",
        "not json             |",
        "''                   |"
    })
    void isparkSaysItWithIsOpen(String metadata, MunicipalOpenState expected) {
        assertThat(MunicipalOpenStatePolicy.stated(MunicipalSourceIdentity.ISPARK, metadata)).isEqualTo(expected);
    }

    @ParameterizedTest
    @CsvSource(delimiter = '|', value = {
        "{\"status\":\"Closed\"}   | CLOSED",
        "{\"status\":\" closed \"} | CLOSED",
        "{\"status\":\"Opened\"}   | OPEN",
        "{\"status\":\"Open\"}     |",
        "{\"status\":\"Bakımda\"}  |",
        "{\"status\":null}         |",
        "{\"isOpen\":0}            |",
        "[]                        |"
    })
    void izumSaysItWithStatus(String metadata, MunicipalOpenState expected) {
        assertThat(MunicipalOpenStatePolicy.stated(MunicipalSourceIdentity.IZUM, metadata)).isEqualTo(expected);
    }

    @Test
    void otherSourcesHaveNoWordForIt() {
        String both = "{\"isOpen\":0,\"status\":\"Closed\"}";
        assertThat(MunicipalOpenStatePolicy.stated(MunicipalSourceIdentity.OSM, both)).isNull();
        assertThat(MunicipalOpenStatePolicy.stated(IzelmanSourceKeys.CLOSED, both)).isNull();
        assertThat(MunicipalOpenStatePolicy.stated(null, both)).isNull();
        assertThat(MunicipalOpenStatePolicy.stated(MunicipalSourceIdentity.ISPARK, null)).isNull();
    }
}
