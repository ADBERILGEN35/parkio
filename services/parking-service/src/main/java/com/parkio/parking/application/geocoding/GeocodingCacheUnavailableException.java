package com.parkio.parking.application.geocoding;

/**
 * Signals that the cache of the searches did not answer a read, which may have cost the search the whole time limit
 * of its connection. {@link GeocodingService} handles it: the search goes on without the cache.
 */
public class GeocodingCacheUnavailableException extends RuntimeException {

    public GeocodingCacheUnavailableException(String message, Throwable cause) {
        super(message, cause);
    }
}
