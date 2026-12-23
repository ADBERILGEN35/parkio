package com.parkio.parking.infrastructure.geocoding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowable;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import com.parkio.parking.application.geocoding.GeocodingUnavailableException;
import com.parkio.parking.application.port.GeocodingProvider;
import com.parkio.parking.infrastructure.client.Jackson2RestClientBuilder;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import com.sun.net.httpserver.HttpServer;
import io.github.resilience4j.circuitbreaker.CallNotPermittedException;
import io.github.resilience4j.circuitbreaker.CircuitBreaker;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.ratelimiter.RequestNotPermitted;
import io.github.resilience4j.springboot.bulkhead.autoconfigure.BulkheadAutoConfiguration;
import io.github.resilience4j.springboot.circuitbreaker.autoconfigure.CircuitBreakerAutoConfiguration;
import io.github.resilience4j.springboot.ratelimiter.autoconfigure.RateLimiterAutoConfiguration;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.autoconfigure.ImportAutoConfiguration;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.EnableAspectJAutoProxy;
import org.springframework.context.annotation.Import;
import org.springframework.core.env.EnumerablePropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.client.RestClient;

/**
 * The provider bean behind the limiter, bulkhead and breaker as production configures them: the
 * {@code resilience4j} section of the production application.yml (read from disk, because the test
 * application.yml shadows it), the real annotations, and a local server in place of Nominatim.
 */
@SpringBootTest(classes = NominatimGeocodingProviderResilienceTest.ProviderOnly.class)
class NominatimGeocodingProviderResilienceTest {

    private static final int CALLERS = 8;
    private static final int SEARCHES_PER_CALLER = 1_000;
    private static final String LIMITER =
            "resilience4j.ratelimiter.instances." + NominatimGeocodingProvider.RESILIENCE_INSTANCE + ".";
    private static final java.util.Set<String> LIMITER_OVERRIDES = java.util.Set.of(
            LIMITER + "limit-for-period", LIMITER + "limit-refresh-period", LIMITER + "timeout-duration");
    private static HttpServer nominatim;

    @Autowired
    private GeocodingProvider provider;

    @Autowired
    private CircuitBreakerRegistry breakers;

    @BeforeAll
    static void startNominatim() throws IOException {
        nominatim = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        nominatim.createContext("/search", exchange -> {
            byte[] body = "[]".getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        nominatim.start();
    }

    @AfterAll
    static void stopNominatim() {
        nominatim.stop(0);
    }

    @DynamicPropertySource
    static void productionResilience(DynamicPropertyRegistry registry) throws IOException {
        for (PropertySource<?> source : new YamlPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.yml"))) {
            for (String name : ((EnumerablePropertySource<?>) source).getPropertyNames()) {
                if (name.startsWith("resilience4j.") && !LIMITER_OVERRIDES.contains(name)) {
                    registry.add(name, () -> source.getProperty(name));
                }
            }
        }
        // One permit for the whole test and no wait for one: exactly one caller reaches Nominatim and the
        // others are turned away, however slow the runner (with 1 permit a second and 500 ms of wait, a
        // slow runner let three or four through).
        registry.add(LIMITER + "limit-for-period", () -> "1");
        registry.add(LIMITER + "limit-refresh-period", () -> "1h");
        registry.add(LIMITER + "timeout-duration", () -> "0");
        registry.add("parkio.geocoding.provider.base-url",
                () -> "http://localhost:" + nominatim.getAddress().getPort());
    }

    @Test
    void aBurstTheLimiterTurnsAwayLeavesTheBreakerClosed() throws Exception {
        CircuitBreaker breaker = breakers.circuitBreaker(NominatimGeocodingProvider.RESILIENCE_INSTANCE);
        List<Callable<Boolean>> searches = new ArrayList<>();
        for (int i = 0; i < CALLERS; i++) {
            String query = "alsancak " + i;
            searches.add(() -> turnedAwayByTheLimiter(query));
        }

        int turnedAway = 0;
        int answered = 0;
        ExecutorService callers = Executors.newFixedThreadPool(CALLERS);
        try {
            for (Future<Boolean> search : callers.invokeAll(searches)) {
                if (search.get()) {
                    turnedAway++;
                } else {
                    answered++;
                }
            }
        } finally {
            callers.shutdownNow();
        }

        // One permit: one caller is answered and the seven others are turned away, enough to trip the
        // breaker if it counted them.
        assertThat(answered).isEqualTo(1);
        assertThat(turnedAway).isEqualTo(CALLERS - 1);
        assertThat(turnedAway).isGreaterThanOrEqualTo(breaker.getCircuitBreakerConfig().getMinimumNumberOfCalls());
        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.CLOSED);
        assertThat(breaker.getMetrics().getNumberOfFailedCalls()).isZero();
    }

    /**
     * Resilience4j switches the access to a fallback that is not public on before each call and off after it,
     * on one {@code Method} that all callers share: some callers then got an {@code IllegalAccessException}, a
     * 500, instead of the answer meant for them. The open breaker sends every search to the fallback and
     * leaves the limiter's one permit to the other test.
     */
    @Test
    void searchesThatFailAtTheSameTimeAreAllReportedAsUnavailable() throws Exception {
        CircuitBreaker breaker = breakers.circuitBreaker(NominatimGeocodingProvider.RESILIENCE_INSTANCE);
        CyclicBarrier start = new CyclicBarrier(CALLERS);
        Callable<List<Throwable>> caller = () -> {
            List<Throwable> failures = new ArrayList<>();
            start.await();
            for (int i = 0; i < SEARCHES_PER_CALLER; i++) {
                failures.add(catchThrowable(() -> provider.search("alsancak", 5, null)));
            }
            return failures;
        };

        List<Throwable> failures = new ArrayList<>();
        ExecutorService callers = Executors.newFixedThreadPool(CALLERS);
        Logger providerLog = (Logger) LoggerFactory.getLogger(NominatimGeocodingProvider.class);
        providerLog.setLevel(Level.OFF); // one warning per search
        breaker.transitionToForcedOpenState();
        try {
            for (Future<List<Throwable>> search : callers.invokeAll(Collections.nCopies(CALLERS, caller))) {
                failures.addAll(search.get());
            }
        } finally {
            callers.shutdownNow();
            breaker.transitionToClosedState();
            providerLog.setLevel(null);
        }

        assertThat(failures).hasSize(CALLERS * SEARCHES_PER_CALLER)
                .filteredOn(failure -> !(failure instanceof GeocodingUnavailableException
                        && failure.getCause() instanceof CallNotPermittedException))
                .isEmpty();
    }

    private boolean turnedAwayByTheLimiter(String query) {
        try {
            provider.search(query, 5, null);
            return false;
        } catch (GeocodingUnavailableException unavailable) {
            return unavailable.getCause() instanceof RequestNotPermitted;
        }
    }

    @Configuration(proxyBeanMethods = false)
    @EnableAspectJAutoProxy(proxyTargetClass = true) // as Spring Boot does: a public fallback runs on the proxy
    @ImportAutoConfiguration({
            CircuitBreakerAutoConfiguration.class,
            RateLimiterAutoConfiguration.class,
            BulkheadAutoConfiguration.class
    })
    @EnableConfigurationProperties(GeocodingProperties.class)
    @Import(NominatimGeocodingProvider.class)
    static class ProviderOnly {

        @Bean
        RestClient.Builder restClientBuilder() {
            return Jackson2RestClientBuilder.builder();
        }
    }
}
