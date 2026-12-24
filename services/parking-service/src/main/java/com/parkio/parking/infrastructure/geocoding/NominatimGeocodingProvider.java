package com.parkio.parking.infrastructure.geocoding;

import com.parkio.parking.application.geocoding.GeocodeNear;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.application.geocoding.GeocodingUnavailableException;
import com.parkio.parking.application.port.GeocodingProvider;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import io.github.resilience4j.bulkhead.annotation.Bulkhead;
import io.github.resilience4j.circuitbreaker.annotation.CircuitBreaker;
import io.github.resilience4j.ratelimiter.annotation.RateLimiter;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.SimpleClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

/**
 * Nominatim (OpenStreetMap) adapter for {@link GeocodingProvider}. The previous
 * browser-direct call now lives here — server-side — so the provider's usage
 * policy can be honored (descriptive {@code User-Agent}, an outbound rate limit)
 * and the key/host is never exposed to the client.
 *
 * <p>Resilience (Resilience4j, instance {@code geocoding}):
 * <ul>
 *   <li><b>timeout</b> — short connect/read timeouts on the HTTP client (same
 *       pattern as {@code MediaServiceClient}), so a slow provider fails fast;</li>
 *   <li><b>rate limiter</b> — caps <em>outbound</em> calls (≤1/s by default) to
 *       respect Nominatim's policy regardless of inbound load;</li>
 *   <li><b>bulkhead</b> — caps concurrent provider calls so a stall can never
 *       exhaust parking-service request threads;</li>
 *   <li><b>circuit breaker</b> — opens on sustained failures and short-circuits.</li>
 * </ul>
 * Any of these tripping routes through {@link #searchFallback}, which raises a
 * {@link GeocodingUnavailableException} for the application service to degrade on.
 *
 * <p>Pieces of railway lines are left out: the provider answers them with a point somewhere on the line, which can
 * lie far from the station that was meant.
 *
 * <p>Metrics and traces of the outbound call record its path only, never the search text or
 * the near point ({@link NominatimObservationConvention}).
 */
@Component
public class NominatimGeocodingProvider implements GeocodingProvider {

    private static final Logger log = LoggerFactory.getLogger(NominatimGeocodingProvider.class);

    static final String RESILIENCE_INSTANCE = "geocoding";

    /**
     * How far around a near point the provider is asked to prefer places (#811). Matches the web
     * client's "near the map" radius. Changing it changes cached results: bump the cache key.
     */
    static final double NEAR_RADIUS_KM = 50.0;
    /** Kilometres per degree of latitude (and of longitude at the equator). */
    private static final double KM_PER_DEGREE = 111.32;

    /**
     * The most results the provider gives for one request. "Göztepe Parkı" in İstanbul is answered with sixteen
     * pieces of a metro line before the park, so asking for no more than the caller wants would leave nothing.
     */
    private static final int PROVIDER_LIMIT = 40;

    private static final String RAILWAY = "railway/";
    /** Everything else of the railway is a line or a piece of one, planned and closed lines included. */
    private static final Set<String> RAILWAY_STOPS = Set.of("railway/station", "railway/halt", "railway/stop",
            "railway/platform", "railway/tram_stop", "railway/subway_entrance", "railway/train_station_entrance");
    private static final Set<String> STOPS_AND_FOUNTAINS = Set.of(
            "highway/bus_stop", "amenity/fountain", "amenity/drinking_water");

    /**
     * A template, so each value is encoded on its own (an {@code &} in the search text stays part
     * of it) and the query values never become part of the template the client records.
     */
    private static final String SEARCH_URI = "/search?q={q}&format=jsonv2&addressdetails=1"
            + "&countrycodes={countrycodes}&accept-language={language}&limit={limit}";
    /** bounded=0: places inside the box rank higher, places outside are still returned. */
    private static final String NEAR_PARAMS = "&viewbox={viewbox}&bounded=0";

    private final RestClient restClient;
    private final GeocodingProperties.Provider config;

    public NominatimGeocodingProvider(RestClient.Builder restClientBuilder, GeocodingProperties properties) {
        this.config = properties.getProvider();
        SimpleClientHttpRequestFactory requestFactory = new SimpleClientHttpRequestFactory();
        requestFactory.setConnectTimeout(config.getConnectTimeout());
        requestFactory.setReadTimeout(config.getReadTimeout());
        this.restClient = restClientBuilder
                .baseUrl(config.getBaseUrl())
                .requestFactory(requestFactory)
                .defaultHeader(HttpHeaders.USER_AGENT, config.getUserAgent())
                .defaultHeader(HttpHeaders.ACCEPT, MediaType.APPLICATION_JSON_VALUE)
                // Replaces the convention Spring Boot set on the injected builder, for this client only.
                .observationConvention(new NominatimObservationConvention())
                .build();
    }

    @Override
    @CircuitBreaker(name = RESILIENCE_INSTANCE, fallbackMethod = "searchFallback")
    @RateLimiter(name = RESILIENCE_INSTANCE)
    @Bulkhead(name = RESILIENCE_INSTANCE)
    public List<GeocodeResult> search(String query, int limit, GeocodeNear near) {
        Map<String, Object> values = new HashMap<>();
        values.put("q", query);
        values.put("countrycodes", config.getCountryCodes());
        values.put("language", config.getLanguage());
        values.put("limit", PROVIDER_LIMIT);
        String template = SEARCH_URI;
        if (near != null) {
            values.put("viewbox", viewbox(near));
            template += NEAR_PARAMS;
        }

        NominatimItem[] items = restClient.get().uri(template, values).retrieve().body(NominatimItem[].class);
        return items == null ? List.of() : places(items, limit);
    }

    /**
     * The provider's order, with stops and fountains at the end. One that bears the name of a settlement of its
     * province is left out: the settlement is meant ("Çeşme"), and the apps list near places first, so the stop
     * would stand above it wherever it comes here.
     */
    private static List<GeocodeResult> places(NominatimItem[] items, int limit) {
        Set<String> settlements = Arrays.stream(items)
                .filter(item -> item != null && isSettlement(item.kind()))
                .map(NominatimItem::nameAndProvince)
                .collect(Collectors.toSet());
        List<GeocodeResult> results = new ArrayList<>();
        List<GeocodeResult> stopsAndFountains = new ArrayList<>();
        for (NominatimItem item : items) {
            if (item == null || isRailwayLine(item.kind())) {
                continue;
            }
            boolean stopOrFountain = STOPS_AND_FOUNTAINS.contains(item.kind());
            GeocodeResult result = toResult(item);
            if (result != null && !(stopOrFountain && settlements.contains(item.nameAndProvince()))) {
                (stopOrFountain ? stopsAndFountains : results).add(result);
            }
        }
        results.addAll(stopsAndFountains);
        return List.copyOf(results.subList(0, Math.min(limit, results.size())));
    }

    private static boolean isRailwayLine(String kind) {
        return kind.startsWith(RAILWAY) && !RAILWAY_STOPS.contains(kind);
    }

    private static boolean isSettlement(String kind) {
        return kind.startsWith("place/") || kind.equals("boundary/administrative");
    }

    /**
     * Resilience fallback: invoked when the call fails or a policy trips (circuit
     * open / bulkhead full / rate limit exceeded / transport error). Translates any
     * cause into {@link GeocodingUnavailableException} so the service degrades.
     *
     * <p>Public on purpose: Resilience4j switches the access to any other method on before each call and off
     * after it, for all callers at once, so of two searches that failed together one could end in an
     * {@code IllegalAccessException} (a 500).
     */
    @SuppressWarnings("unused") // referenced by name from @CircuitBreaker(fallbackMethod = ...)
    public List<GeocodeResult> searchFallback(String query, int limit, GeocodeNear near, Throwable cause) {
        log.warn("geocoding provider unavailable: {}", cause.getClass().getSimpleName());
        throw new GeocodingUnavailableException("Geocoding provider is unavailable.", cause);
    }

    /**
     * Nominatim {@code viewbox} reaching {@value #NEAR_RADIUS_KM} km from {@code near} in each
     * direction, as {@code left,top,right,bottom} (west, north, east, south), clamped to valid
     * coordinates. Written with a dot for decimals whatever the default locale.
     */
    static String viewbox(GeocodeNear near) {
        double latSpan = NEAR_RADIUS_KM / KM_PER_DEGREE;
        // A degree of longitude shrinks towards the poles; the floor keeps the span finite there.
        double lngSpan = NEAR_RADIUS_KM / (KM_PER_DEGREE * Math.max(Math.cos(Math.toRadians(near.lat())), 0.01));
        double west = Math.max(near.lng() - lngSpan, -180.0);
        double east = Math.min(near.lng() + lngSpan, 180.0);
        double north = Math.min(near.lat() + latSpan, 90.0);
        double south = Math.max(near.lat() - latSpan, -90.0);
        return String.format(Locale.ROOT, "%.4f,%.4f,%.4f,%.4f", west, north, east, south);
    }

    /** Derives the two labels and the id; null for an item without a position. */
    private static GeocodeResult toResult(NominatimItem item) {
        double lat = parseCoordinate(item.lat());
        double lng = parseCoordinate(item.lon());
        if (!Double.isFinite(lat) || !Double.isFinite(lng)) {
            return null;
        }
        NominatimAddress address = item.address() == null ? new NominatimAddress() : item.address();

        String city = firstNonBlank(address.city(), address.town(), address.village(),
                address.province(), address.state());
        String district = firstNonBlank(address.city_district(), address.district(),
                address.county(), address.suburb(), address.quarter());

        // De-duplicate (district == city) and drop blanks, preserving order.
        Set<String> secondaryParts = new LinkedHashSet<>();
        if (district != null) {
            secondaryParts.add(district);
        }
        if (city != null) {
            secondaryParts.add(city);
        }
        String secondary = String.join(", ", secondaryParts);

        String displayName = trimToEmpty(item.display_name());
        String firstSegment = displayName.contains(",") ? displayName.substring(0, displayName.indexOf(',')).trim()
                : displayName;
        String primary = firstNonBlank(item.name(), streetAndNumber(address, firstSegment), firstSegment,
                address.road(), address.pedestrian(), displayName);
        if (primary == null) {
            primary = displayName;
        }

        String id = item.place_id() != null && !item.place_id().isBlank()
                ? item.place_id()
                : lat + "," + lng;

        // The province is kept apart: the secondary label names only the town when there is one (Çeşme, not
        // Çeşme, İzmir), so the clients can add the province to the suggestion line.
        return new GeocodeResult(
                id,
                displayName.isBlank() ? primary : displayName,
                primary.isBlank() ? displayName : primary,
                secondary,
                lat,
                lng,
                trimToNull(address.province()));
    }

    /**
     * "Bağdat Caddesi 250" where the address begins with a house number, which names nothing by itself. A shopping
     * centre can have its name in that place ("Akasya AVM"), so a longer text without a digit is not a number.
     */
    private static String streetAndNumber(NominatimAddress address, String firstSegment) {
        String street = firstNonBlank(address.road(), address.pedestrian());
        String number = trimToEmpty(address.house_number());
        boolean isNumber = number.length() == 1 || number.chars().anyMatch(Character::isDigit);
        return street != null && isNumber && number.equals(firstSegment) ? street + " " + number : null;
    }

    private static double parseCoordinate(String raw) {
        if (raw == null || raw.isBlank()) {
            return Double.NaN;
        }
        try {
            return Double.parseDouble(raw.trim());
        } catch (NumberFormatException ex) {
            return Double.NaN;
        }
    }

    private static String firstNonBlank(String... values) {
        for (String value : values) {
            if (value != null && !value.isBlank()) {
                return value.trim();
            }
        }
        return null;
    }

    private static String trimToEmpty(String value) {
        return value == null ? "" : value.trim();
    }

    private static String trimToNull(String value) {
        if (value == null) {
            return null;
        }
        String trimmed = value.trim();
        return trimmed.isEmpty() ? null : trimmed;
    }
}
