package com.parkio.parking.application.port;

import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.application.geocoding.GeocodingCacheUnavailableException;
import java.util.List;
import java.util.Optional;

/**
 * Outbound port for caching geocoding results. The cache is best-effort: geocoding
 * keeps working without it. A read and a write say that the backend did not answer,
 * so that one search does not wait for it again.
 *
 * <p>An empty-but-present list is a valid cached value (the "negative cache" for
 * queries the provider returned nothing for), distinct from {@link Optional#empty()}
 * which means "not cached".
 */
public interface GeocodingCache {

    /**
     * @return the cached results for {@code key}, or empty when there are none
     * @throws GeocodingCacheUnavailableException when the backend did not answer
     */
    Optional<List<GeocodeResult>> get(String key);

    /**
     * Store {@code results} under {@code key}. The implementation chooses how long they stay: briefly when they
     * are empty, longest for a caller with an account. Both kinds of caller read the same entries.
     *
     * @throws GeocodingCacheUnavailableException when the backend did not answer
     */
    void put(String key, List<GeocodeResult> results, GeocodeCaller caller);
}
