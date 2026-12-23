package com.parkio.parking.application.command;

import java.util.UUID;

/**
 * Nearby-search request. {@code radiusMeters} and {@code limit} are optional;
 * {@code null} means "use the configured default".
 *
 * <p>{@code logSearch} is false for lookups around a destination the user plans to go to (the
 * recommendation assistant): those coordinates say where the user is going, not where they search
 * from, and must not be stored as a search log row. It is false as well for the check Smart Return
 * makes around a saved home, which is no search of the user at all.
 */
public record SearchNearbyQuery(
        UUID searcherUserId,
        double latitude,
        double longitude,
        Double radiusMeters,
        Integer limit,
        boolean logSearch) {

    public SearchNearbyQuery(
            UUID searcherUserId, double latitude, double longitude, Double radiusMeters, Integer limit) {
        this(searcherUserId, latitude, longitude, radiusMeters, limit, true);
    }

    public static SearchNearbyQuery destinationLookup(
            UUID searcherUserId, double latitude, double longitude, Double radiusMeters, Integer limit) {
        return new SearchNearbyQuery(searcherUserId, latitude, longitude, radiusMeters, limit, false);
    }

    /** A search another service makes by itself: nobody's id, and no search log row. */
    public static SearchNearbyQuery automaticLookup(
            double latitude, double longitude, Double radiusMeters, Integer limit) {
        return new SearchNearbyQuery(null, latitude, longitude, radiusMeters, limit, false);
    }
}
