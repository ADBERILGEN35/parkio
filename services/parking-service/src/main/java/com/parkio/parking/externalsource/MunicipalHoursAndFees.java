package com.parkio.parking.externalsource;

/**
 * When a car park is open and whether the first minutes cost something, as its city writes it; {@code null} where the
 * city says nothing. None of it says "open now" ({@link MunicipalOpenState} does), and there is no amount of money.
 *
 * @param openingHours     null as well when they differ by day or go around the clock
 * @param aroundTheClock   true: the city says 24 hours, and its last word was not "closed"; false: it gives hours, or
 *                         says that it is not
 * @param paid             the city's word, which only İZUM gives
 * @param firstFreeMinutes the first minutes that cost nothing, which only İSPARK gives; 0 is an answer
 */
public record MunicipalHoursAndFees(
        MunicipalOpeningHours openingHours, Boolean aroundTheClock, Boolean paid, Integer firstFreeMinutes) {
    public static final MunicipalHoursAndFees NONE = new MunicipalHoursAndFees(null, null, null, null);
}
