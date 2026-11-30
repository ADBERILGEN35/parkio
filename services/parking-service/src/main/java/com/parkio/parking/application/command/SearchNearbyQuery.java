package com.parkio.parking.application.command;

import java.util.UUID;

/**
 * Nearby-search request. {@code radiusMeters} and {@code limit} are optional;
 * {@code null} means "use the configured default".
 *
 * <p>{@code logSearch} is false for a client's automatic refetch of results it already shows
 * (polling, window focus; {@code refresh=true}): it is answered like any search but writes no
 * {@code parking_spot_search_logs} row, so a map left open stores no location trail (#669).
 */
public record SearchNearbyQuery(
        UUID searcherUserId,
        double latitude,
        double longitude,
        Double radiusMeters,
        Integer limit,
        boolean logSearch) {

    /** A search the user made, which is logged. */
    public SearchNearbyQuery(
            UUID searcherUserId, double latitude, double longitude, Double radiusMeters, Integer limit) {
        this(searcherUserId, latitude, longitude, radiusMeters, limit, true);
    }
}
