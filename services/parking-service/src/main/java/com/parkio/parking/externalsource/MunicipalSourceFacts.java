package com.parkio.parking.externalsource;

/**
 * What the source of a car park says about it besides its place and its count. Every value is the source's own
 * word; {@code null} means that the source says nothing.
 *
 * @param openState open or closed now, from a reading that is not stale; an older reading says nothing about now
 */
public record MunicipalSourceFacts(MunicipalOpenState openState) {
    public static final MunicipalSourceFacts NONE = new MunicipalSourceFacts(null);
}
