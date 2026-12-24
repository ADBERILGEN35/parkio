package com.parkio.parking.externalsource;

import java.time.Instant;
import java.time.LocalDate;
import java.time.ZoneOffset;

/**
 * The day of the city's list that a row was copied from. İZELMAN's car parks and streets come from files the city
 * dates; the day of our import would make a list of 2022 look new. İZUM and İSPARK are read live, and the date of an
 * OpenStreetMap extract says nothing about the city.
 */
public final class MunicipalListDatePolicy {
    private MunicipalListDatePolicy() {}

    public static LocalDate listDate(String sourceKey, Instant contentAt) {
        if (contentAt == null || !MunicipalSourceIdentity.isIzelman(sourceKey)) {
            return null;
        }
        // Stored as midnight UTC of the day that the city names.
        return LocalDate.ofInstant(contentAt, ZoneOffset.UTC);
    }
}
