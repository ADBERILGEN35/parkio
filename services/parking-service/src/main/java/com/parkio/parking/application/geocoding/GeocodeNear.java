package com.parkio.parking.application.geocoding;

/**
 * The point a place search should prefer: the centre of the map the user is looking at (#811).
 * The provider ranks places around it higher but still returns places elsewhere, so it is a
 * hint, never a filter.
 *
 * @param lat latitude, -90 to 90
 * @param lng longitude, -180 to 180
 */
public record GeocodeNear(double lat, double lng) {

    /**
     * {@link #rounded()} keeps two decimal places: about 1 km. Users looking at the same area share
     * cache entries, and the provider is never sent a finer location than this.
     */
    private static final double PRECISION = 100.0;

    /** @throws IllegalArgumentException when a coordinate is not finite or out of range (HTTP 400) */
    public GeocodeNear {
        if (!Double.isFinite(lat) || lat < -90.0 || lat > 90.0) {
            throw new IllegalArgumentException("lat must be between -90 and 90.");
        }
        if (!Double.isFinite(lng) || lng < -180.0 || lng > 180.0) {
            throw new IllegalArgumentException("lng must be between -180 and 180.");
        }
    }

    /**
     * The point from two optional request parameters: both or neither.
     *
     * @return {@code null} when both are absent
     * @throws IllegalArgumentException when only one is given, or a coordinate is invalid
     */
    public static GeocodeNear ofNullable(Double lat, Double lng) {
        if (lat == null && lng == null) {
            return null;
        }
        if (lat == null || lng == null) {
            throw new IllegalArgumentException("lat and lng must be given together.");
        }
        return new GeocodeNear(lat, lng);
    }

    /** This point rounded to two decimal places (about 1 km). */
    public GeocodeNear rounded() {
        return new GeocodeNear(round(lat), round(lng));
    }

    private static double round(double value) {
        // Math.round returns a long, so the result is never -0.0.
        return Math.round(value * PRECISION) / PRECISION;
    }
}
