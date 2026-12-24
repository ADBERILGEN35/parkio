package com.parkio.parking.externalsource;

import java.time.LocalDate;

/**
 * What the source of a car park says about it besides its place and its count. Every value is the source's own
 * word; {@code null} means that the source says nothing.
 *
 * @param openState open or closed now, from a reading that is not stale; an older reading says nothing about now
 * @param listDate  day of the city's list the row was copied from; only İZELMAN's rows come from a dated list
 * @param hoursAndFees never null; its values may be
 */
public record MunicipalSourceFacts(
        MunicipalOpenState openState, LocalDate listDate, MunicipalHoursAndFees hoursAndFees) {
    public static final MunicipalSourceFacts NONE = new MunicipalSourceFacts(null, null, MunicipalHoursAndFees.NONE);
}
