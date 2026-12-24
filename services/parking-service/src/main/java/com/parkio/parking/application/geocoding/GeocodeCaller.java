package com.parkio.parking.application.geocoding;

/** Who searches: one place provider serves everybody, and callers without an account get a small share of it. */
public enum GeocodeCaller {
    SIGNED_IN,
    ANONYMOUS
}
