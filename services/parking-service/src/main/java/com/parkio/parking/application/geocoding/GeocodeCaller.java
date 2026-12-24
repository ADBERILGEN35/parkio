package com.parkio.parking.application.geocoding;

import java.util.Objects;
import java.util.UUID;

/**
 * Who searches: one place provider serves everybody, so each account gets a share of it, and all callers without an
 * account get a small one together.
 *
 * @param account {@code null} for a caller without an account
 */
public record GeocodeCaller(UUID account) {

    public static final GeocodeCaller ANONYMOUS = new GeocodeCaller(null);

    public static GeocodeCaller signedIn(UUID account) {
        return new GeocodeCaller(Objects.requireNonNull(account, "account"));
    }

    public boolean isAnonymous() {
        return account == null;
    }
}
