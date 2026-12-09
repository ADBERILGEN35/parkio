package com.parkio.parking.infrastructure.geocoding;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.geocoding.GeocodingUnavailableException;
import com.parkio.parking.application.port.GeocodingProvider;
import com.parkio.parking.infrastructure.client.Jackson2RestClientBuilder;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import com.sun.net.httpserver.HttpServer;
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
import java.util.List;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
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
                if (name.startsWith("resilience4j.")) {
                    registry.add(name, () -> source.getProperty(name));
                }
            }
        }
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
        ExecutorService callers = Executors.newFixedThreadPool(CALLERS);
        try {
            for (Future<Boolean> search : callers.invokeAll(searches)) {
                if (search.get()) {
                    turnedAway++;
                }
            }
        } finally {
            callers.shutdownNow();
        }

        // One provider call a second: the rest of the burst is turned away, often enough to trip
        // the breaker if it counted them.
        assertThat(turnedAway).isGreaterThanOrEqualTo(breaker.getCircuitBreakerConfig().getMinimumNumberOfCalls());
        assertThat(breaker.getState()).isEqualTo(CircuitBreaker.State.CLOSED);
        assertThat(breaker.getMetrics().getNumberOfFailedCalls()).isZero();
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
    @EnableAspectJAutoProxy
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
