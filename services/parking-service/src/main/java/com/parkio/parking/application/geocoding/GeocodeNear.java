package com.parkio.parking.application.geocoding;

import java.util.regex.Pattern;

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
     * {@link #rounded()} keeps one decimal place: about 10 km. That is all a 50 km preference needs.
     * The point may be the user's own position or saved home, so the provider and the cache never
     * get a finer location than this, and users looking at the same area share cache entries.
     */
    private static final double PRECISION = 10.0;

    /**
     * A plain decimal: no sign other than '-', no exponent, hex, type suffix, NaN or Infinity, which
     * {@link Double#parseDouble} would otherwise accept.
     */
    private static final Pattern PLAIN_DECIMAL = Pattern.compile("-?\\d{1,3}(\\.\\d{1,17})?");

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

    /**
     * The point from the raw {@code lat} and {@code lng} request parameters, the same way on the
     * authenticated and the public search: both or neither, each a plain decimal such as
     * {@code 38.42} or {@code -3} (surrounding spaces allowed).
     *
     * @return {@code null} when both are absent
     * @throws IllegalArgumentException when only one is given, a value is not a plain decimal, or a
     *         coordinate is out of range
     */
    public static GeocodeNear parse(String lat, String lng) {
        return ofNullable(parseCoordinate("lat", lat), parseCoordinate("lng", lng));
    }

    private static Double parseCoordinate(String name, String raw) {
        if (raw == null) {
            return null;
        }
        String trimmed = raw.trim();
        if (!PLAIN_DECIMAL.matcher(trimmed).matches()) {
            throw new IllegalArgumentException(name + " must be a decimal number.");
        }
        return Double.parseDouble(trimmed);
    }

    /** This point rounded to one decimal place (about 10 km). */
    public GeocodeNear rounded() {
        return new GeocodeNear(round(lat), round(lng));
    }

    private static double round(double value) {
        // Math.round returns a long, so the result is never -0.0.
        return Math.round(value * PRECISION) / PRECISION;
    }
}
