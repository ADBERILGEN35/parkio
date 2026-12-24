package com.parkio.parking.application.geocoding;

import com.parkio.parking.application.port.AccountSearchShare;
import com.parkio.parking.application.port.AnonymousSearchShare;
import com.parkio.parking.application.port.GeocodingCache;
import com.parkio.parking.application.port.GeocodingProvider;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicLong;
import java.util.stream.Stream;
import org.springframework.stereotype.Service;

/**
 * Forward-geocoding application service: the single place that validates input,
 * serves from cache, calls the provider on a miss, and degrades gracefully.
 *
 * <p>Flow: validate → {@link CarParkNames own car parks} → cache lookup → (miss) provider call → cache store →
 * return, car parks first. The provider is not asked for the whole name of a car park, and asked once more when it
 * knows nothing and {@link KnownPlaces} tells what was meant. It allows one request
 * a second for all of Parkio, so on a miss each request needs a place in a share first: the account's own ({@link
 * AccountSearchShare}), or the one of all callers without an account ({@link AnonymousSearchShare}). An answer from
 * the cache costs nothing. A cache that does not answer is not asked again by the same search.
 * A {@link GeocodingUnavailableException} from the provider degrades to a result set without places, marked as
 * degraded and deliberately <em>not</em> cached (so an outage never poisons
 * the negative cache). The parking nearby-search path is unaffected: it takes
 * coordinates directly and never touches this service.
 *
 * <p>An optional {@link GeocodeNear} point (the visible map's centre, #811) makes the provider
 * prefer places around it. It is rounded to about 10 km before it reaches the cache key or the
 * provider, so a precise position never leaves the service and users looking at the same area
 * share cache entries.
 */
@Service
public class GeocodingService {

    /** Mirrors the frontend's typeahead minimum and provider sanity bounds. */
    static final int MIN_QUERY_LENGTH = 3;
    static final int MAX_QUERY_LENGTH = 256;
    static final int MIN_LIMIT = 1;
    static final int MAX_LIMIT = 10;
    static final int DEFAULT_LIMIT = 5;

    /**
     * Cache-key namespace. The configured country and language follow it in every key (v3), so a change of
     * either is answered by the provider and not by a day of older entries. Bump the version when another
     * provider setting changes (its address, or the size of the area a near point asks it to prefer), when
     * a result gains a field, as v2 did for the province, or when results are chosen or named differently (v4).
     */
    private static final String CACHE_KEY_VERSION = "geo:v4";

    private final GeocodingProvider provider;
    private final GeocodingCache cache;
    private final AccountSearchShare accountShare;
    private final AnonymousSearchShare anonymousShare;
    private final CarParkNames carParkNames;
    private final String cacheKeyPrefix;
    private final AtomicLong searches = new AtomicLong();

    public GeocodingService(GeocodingProvider provider, GeocodingCache cache, AccountSearchShare accountShare,
                            AnonymousSearchShare anonymousShare, CarParkNames carParkNames,
                            GeocodingProperties properties) {
        this.provider = provider;
        this.cache = cache;
        this.accountShare = accountShare;
        this.anonymousShare = anonymousShare;
        this.carParkNames = carParkNames;
        this.cacheKeyPrefix = CACHE_KEY_VERSION
                + ":" + keyPart(properties.getProvider().getCountryCodes())
                + ":" + keyPart(properties.getProvider().getLanguage());
    }

    /** As configured, because that is what the provider is sent, and {@code "tr, gr"} need not mean {@code "tr,gr"}. */
    private static String keyPart(String setting) {
        return setting == null ? "" : setting;
    }

    /**
     * Resolve free text into candidate places.
     *
     * @param rawQuery user text; trimmed and length-checked (3–256)
     * @param rawLimit optional cap; defaults to {@value #DEFAULT_LIMIT}, bounded 1–10
     * @param near     optional point to prefer (the visible map's centre); {@code null} searches
     *                 with no area preference
     * @param caller   the account that searches, or a caller without one
     * @return ordered candidates (possibly empty), marked degraded when the provider was not asked
     *         or did not answer
     * @throws IllegalArgumentException when the query length or limit is out of range
     *         (mapped to HTTP 400 by the presentation layer)
     */
    public GeocodeSearchOutcome search(String rawQuery, Integer rawLimit, GeocodeNear near, GeocodeCaller caller) {
        String query = rawQuery == null ? "" : rawQuery.trim();
        if (query.length() < MIN_QUERY_LENGTH || query.length() > MAX_QUERY_LENGTH) {
            throw new IllegalArgumentException(
                    "Query must be between " + MIN_QUERY_LENGTH + " and " + MAX_QUERY_LENGTH + " characters.");
        }
        int limit = rawLimit == null ? DEFAULT_LIMIT : rawLimit;
        if (limit < MIN_LIMIT || limit > MAX_LIMIT) {
            throw new IllegalArgumentException(
                    "Limit must be between " + MIN_LIMIT + " and " + MAX_LIMIT + ".");
        }

        CarParkNames.Found own = carParkNames.find(query, near, caller);
        if (own.whole()) {
            return GeocodeSearchOutcome.answered(own.carParks().stream().limit(limit).toList());
        }
        // Rounded once, so the cache entry holds exactly what the provider was asked for.
        GeocodeNear point = near == null ? null : near.rounded();
        long number = searches.incrementAndGet();
        SearchCache remembered = new SearchCache();
        GeocodeSearchOutcome places = places(query, limit, point, caller, number, remembered);
        if (own.carParks().isEmpty()) {
            return places.degraded() || !places.results().isEmpty() ? places : KnownPlaces.meant(query)
                    .map(meant -> places(meant, limit, point, caller, number, remembered)).orElse(places);
        }
        return new GeocodeSearchOutcome(Stream.concat(own.carParks().stream(),
                places.results().stream().filter(place -> !own.contains(place))).limit(limit).toList(),
                places.degraded());
    }

    private GeocodeSearchOutcome places(String query, int limit, GeocodeNear point, GeocodeCaller caller,
                                        long number, SearchCache remembered) {
        String key = cacheKey(query, limit, point);
        Optional<List<GeocodeResult>> cached = remembered.get(key);
        if (cached.isPresent()) {
            return GeocodeSearchOutcome.answered(cached.get());
        }

        if (caller.isAnonymous() ? !anonymousShare.take() : !accountShare.take(caller.account(), number)) {
            return GeocodeSearchOutcome.unanswered();
        }
        List<GeocodeResult> results;
        try {
            results = provider.search(query, limit, point);
        } catch (GeocodingUnavailableException ex) {
            // Degrade to "no suggestions"; do not cache a failure.
            return GeocodeSearchOutcome.unanswered();
        }

        remembered.put(key, results, caller);
        return GeocodeSearchOutcome.answered(results);
    }

    /**
     * The cache as one search uses it. A Redis that takes the connection and never answers costs the full time limit
     * at every call, so after the first one that failed the search neither writes nor reads again.
     */
    private final class SearchCache {

        private boolean unavailable;

        private Optional<List<GeocodeResult>> get(String key) {
            if (unavailable) {
                return Optional.empty();
            }
            try {
                return cache.get(key);
            } catch (GeocodingCacheUnavailableException ex) {
                unavailable = true;
                return Optional.empty();
            }
        }

        private void put(String key, List<GeocodeResult> results, GeocodeCaller caller) {
            if (unavailable) {
                return;
            }
            try {
                cache.put(key, results, caller);
            } catch (GeocodingCacheUnavailableException ex) {
                unavailable = true;
            }
        }
    }

    /**
     * Stable key from the configured country and language, the normalized query + limit
     * (case/whitespace-insensitive), and the rounded near point when there is one. With a point, the
     * {@code near} segment sits where a limit would be, so the two kinds of key never collide.
     */
    private String cacheKey(String query, int limit, GeocodeNear near) {
        String normalized = query.toLowerCase(Locale.ROOT).replaceAll("\\s+", " ");
        if (near == null) {
            return cacheKeyPrefix + ":" + limit + ":" + normalized;
        }
        String point = String.format(Locale.ROOT, "%.1f,%.1f", near.lat(), near.lng());
        return cacheKeyPrefix + ":near:" + point + ":" + limit + ":" + normalized;
    }
}
