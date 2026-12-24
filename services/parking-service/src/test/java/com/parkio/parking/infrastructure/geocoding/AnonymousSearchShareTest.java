package com.parkio.parking.infrastructure.geocoding;

import static com.parkio.parking.application.geocoding.GeocodeCaller.ANONYMOUS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.geocoding.CarParkNames;
import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.application.geocoding.GeocodingService;
import com.parkio.parking.application.port.GeocodingCache;
import com.sun.net.httpserver.HttpServer;
import io.github.resilience4j.ratelimiter.RateLimiter;
import io.github.resilience4j.ratelimiter.RateLimiterConfig;
import io.github.resilience4j.ratelimiter.RateLimiterRegistry;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.convert.DurationStyle;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.EnumerablePropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.util.SystemPropertyUtils;

/**
 * Searches with and without an account on the limiters of the production application.yml (read from disk, because
 * the test application.yml shadows it), with a local server in place of Nominatim.
 */
@SpringBootTest(classes = AnonymousSearchShareTest.WholeSearch.class)
class AnonymousSearchShareTest {

    private static final String EVERYBODY = "resilience4j.ratelimiter.instances.geocoding.";
    private static final String ANONYMOUS_ONLY = "resilience4j.ratelimiter.instances.geocoding-anonymous.";
    private static final AtomicInteger REQUESTS = new AtomicInteger();
    private static HttpServer nominatim;

    @Autowired
    private GeocodingService search;

    @BeforeAll
    static void startNominatim() throws IOException {
        nominatim = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        nominatim.createContext("/search", exchange -> {
            REQUESTS.incrementAndGet();
            byte[] body = """
                    [{"place_id":1,"name":"Alsancak","display_name":"Alsancak, İzmir","lat":"38.43","lon":"27.14"}]
                    """.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
        nominatim.start();
    }

    @AfterAll
    static void stopNominatim() {
        nominatim.stop(0);
    }

    /** Two requests for everybody in an hour instead of one a second, so that a slow runner changes nothing. */
    @DynamicPropertySource
    static void productionResilience(DynamicPropertyRegistry registry) throws IOException {
        EnumerablePropertySource<?> production = production();
        for (String name : production.getPropertyNames()) {
            if (name.startsWith("resilience4j.") && !name.startsWith(EVERYBODY) && !name.startsWith(ANONYMOUS_ONLY)) {
                registry.add(name, () -> production.getProperty(name));
            }
        }
        registry.add(EVERYBODY + "limit-for-period", () -> "2");
        registry.add(ANONYMOUS_ONLY + "limit-for-period",
                () -> production.getProperty(ANONYMOUS_ONLY + "limit-for-period"));
        for (String limiter : List.of(EVERYBODY, ANONYMOUS_ONLY)) {
            registry.add(limiter + "limit-refresh-period", () -> "1h");
            registry.add(limiter + "timeout-duration", () -> "0");
        }
        registry.add("parkio.geocoding.provider.base-url",
                () -> "http://localhost:" + nominatim.getAddress().getPort());
    }

    @Test
    void aSignedInSearchReachesTheProviderWhenAnonymousSearchesHaveUsedUpTheirShare() {
        assertThat(search.search("alsancak 1", 5, null, ANONYMOUS).results()).hasSize(1);
        assertThat(search.search("alsancak 2", 5, null, ANONYMOUS).degraded()).isTrue();
        assertThat(REQUESTS).hasValue(1);

        assertThat(search.search("alsancak 3", 5, null, GeocodeCaller.signedIn(new UUID(0, 1))).results()).hasSize(1);
        assertThat(REQUESTS).hasValue(2);
    }

    /** It would otherwise take the next second, for which a signed-in search may be about to wait. */
    @Test
    @Timeout(10)
    void anAnonymousSearchNeverQueuesForTheProvider() {
        RateLimiterRegistry limiters = RateLimiterRegistry.of(RateLimiterConfig.custom()
                .limitForPeriod(1).limitRefreshPeriod(Duration.ofHours(1)).timeoutDuration(Duration.ofHours(2)).build());
        LimitedAnonymousSearchShare share = new LimitedAnonymousSearchShare(limiters);
        RateLimiter everybody = limiters.rateLimiter(NominatimGeocodingProvider.RESILIENCE_INSTANCE);
        assertThat(everybody.acquirePermission()).isTrue();

        assertThat(share.take()).isFalse();

        assertThat(everybody.getMetrics().getAvailablePermissions()).isZero();
    }

    /** Whoever searches with an account right after somebody without one waits for the next second and gets it. */
    @Test
    void theProductionSettingsLeaveEverySecondRequestToSignedInSearches() throws IOException {
        Duration second = duration(EVERYBODY + "limit-refresh-period");

        assertThat(duration(EVERYBODY + "timeout-duration")).isGreaterThanOrEqualTo(second);
        assertThat(production().getProperty(ANONYMOUS_ONLY + "limit-for-period")).hasToString("1");
        assertThat(duration(ANONYMOUS_ONLY + "limit-refresh-period")).isGreaterThanOrEqualTo(second.multipliedBy(2));
    }

    private static Duration duration(String setting) throws IOException {
        Object value = production().getProperty(setting);
        assertThat(value).as(setting).isNotNull();
        return DurationStyle.detectAndParse(SystemPropertyUtils.resolvePlaceholders(value.toString()));
    }

    private static EnumerablePropertySource<?> production() throws IOException {
        List<PropertySource<?>> sources = new YamlPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.yml"));
        assertThat(sources).hasSize(1);
        return (EnumerablePropertySource<?>) sources.get(0);
    }

    @Configuration(proxyBeanMethods = false)
    @Import({NominatimGeocodingProviderResilienceTest.ProviderOnly.class, LimitedAccountSearchShare.class,
            LimitedAnonymousSearchShare.class, GeocodingService.class})
    static class WholeSearch {

        @Bean
        CarParkNames noCarParkIsCalledLikeThat() {
            CarParkNames names = mock(CarParkNames.class);
            when(names.find(any(), any(), any())).thenReturn(new CarParkNames.Found(List.of(), false));
            return names;
        }

        @Bean
        GeocodingCache nothingIsCached() {
            return new GeocodingCache() {
                @Override
                public Optional<List<GeocodeResult>> get(String key) {
                    return Optional.empty();
                }

                @Override
                public void put(String key, List<GeocodeResult> results, GeocodeCaller caller) {
                }
            };
        }
    }
}
