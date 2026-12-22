package com.parkio.parking.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;

import com.parkio.parking.application.recommendation.ranking.RankingMetrics;
import com.sun.net.httpserver.HttpServer;
import io.github.resilience4j.circuitbreaker.CircuitBreakerConfig;
import io.github.resilience4j.circuitbreaker.CircuitBreakerRegistry;
import io.github.resilience4j.springboot.circuitbreaker.autoconfigure.CircuitBreakerAutoConfiguration;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.FileSystemResource;

class UserFavouritesClientTest {

    private static final String SECRET = "test-internal-secret";
    private static final UUID USER = UUID.fromString("11111111-1111-1111-1111-111111111111");
    private static final UUID FACILITY = UUID.fromString("cccccccc-cccc-cccc-cccc-cccccccccccc");

    private HttpServer server;
    private final AtomicReference<RecordedRequest> recorded = new AtomicReference<>();
    private volatile int responseStatus = 200;
    private volatile String responseBody = "{}";
    private volatile Duration delayBeforeAnswer = Duration.ZERO;
    private volatile Duration delayPerBodyByte = Duration.ZERO;
    private final AtomicInteger calls = new AtomicInteger();
    private final SimpleMeterRegistry registry = new SimpleMeterRegistry();
    private ExecutorService serverThreads;

    private record RecordedRequest(String path, String query, String gatewayAuth, String userId) {}

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        serverThreads = Executors.newCachedThreadPool();
        server.setExecutor(serverThreads);
        server.createContext("/", exchange -> {
            calls.incrementAndGet();
            recorded.set(new RecordedRequest(
                    exchange.getRequestURI().getPath(),
                    exchange.getRequestURI().getRawQuery(),
                    exchange.getRequestHeaders().getFirst("X-Gateway-Auth"),
                    exchange.getRequestHeaders().getFirst("X-User-Id")));
            pause(delayBeforeAnswer);
            byte[] body = responseBody.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(responseStatus, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                if (delayPerBodyByte.isZero()) {
                    out.write(body);
                } else {
                    for (byte b : body) {
                        out.write(b);
                        out.flush();
                        pause(delayPerBodyByte);
                    }
                }
            }
        });
        server.start();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
        serverThreads.shutdownNow();
    }

    private static void pause(Duration duration) {
        try {
            Thread.sleep(duration);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    private UserFavouritesClient client() {
        return client(Duration.ofSeconds(5), CircuitBreakerConfig.ofDefaults());
    }

    private UserFavouritesClient client(Duration lookupBudget, CircuitBreakerConfig breaker) {
        return new UserFavouritesClient(
                Jackson2RestClientBuilder.builder(),
                new RankingMetrics(registry),
                "http://localhost:" + server.getAddress().getPort(),
                SECRET,
                lookupBudget,
                CircuitBreakerRegistry.of(breaker));
    }

    private double lookups(String outcome) {
        Counter counter = registry.find("parkio.spa.ranking.favourite_lookup").tag("outcome", outcome).counter();
        return counter == null ? 0.0 : counter.count();
    }

    @Test
    void returnsFavouritedIdsOnSuccess() {
        responseBody = "{\"favouritedTargetIds\":[\"" + FACILITY + "\"]}";

        Set<UUID> result = client().favouritedMunicipalFacilityIds(USER, Set.of(FACILITY));

        assertThat(result).containsExactly(FACILITY);
        RecordedRequest request = recorded.get();
        assertThat(request.path()).isEqualTo("/api/v1/places/favourites/parking/status");
        assertThat(request.query()).contains("targetIds=" + FACILITY);
        assertThat(request.gatewayAuth()).isEqualTo(SECRET);
        assertThat(request.userId()).isEqualTo(USER.toString());
    }

    @Test
    void failsOpenOnServerError() {
        responseStatus = 500;
        responseBody = "{\"code\":\"INTERNAL_ERROR\"}";

        Set<UUID> result = client().favouritedMunicipalFacilityIds(USER, Set.of(FACILITY));

        assertThat(result).isEmpty();
    }

    @Test
    void aUserServiceThatDoesNotAnswerCostsAtMostTheBudget() {
        delayBeforeAnswer = Duration.ofSeconds(4);
        responseBody = "{\"favouritedTargetIds\":[\"" + FACILITY + "\"]}";
        UserFavouritesClient client = client(Duration.ofMillis(300), CircuitBreakerConfig.ofDefaults());

        long started = System.nanoTime();
        Set<UUID> result = client.favouritedMunicipalFacilityIds(USER, Set.of(FACILITY));

        assertThat(result).isEmpty();
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(2));
        assertThat(lookups("failure")).isEqualTo(1.0);
    }

    /** Every read returns quickly, so a timeout per read would never fire. */
    @Test
    void anAnswerThatTricklesInCostsAtMostTheBudget() {
        delayPerBodyByte = Duration.ofMillis(80);
        responseBody = "{\"favouritedTargetIds\":[\"" + FACILITY + "\"]}";
        UserFavouritesClient client = client(Duration.ofMillis(300), CircuitBreakerConfig.ofDefaults());

        long started = System.nanoTime();
        Set<UUID> result = client.favouritedMunicipalFacilityIds(USER, Set.of(FACILITY));

        assertThat(result).isEmpty();
        assertThat(Duration.ofNanos(System.nanoTime() - started)).isLessThan(Duration.ofSeconds(2));
        assertThat(lookups("failure")).isEqualTo(1.0);
    }

    @Test
    void aUserServiceThatKeepsFailingIsLeftAloneAndAskedAgainLater() {
        CircuitBreakerConfig breaker = CircuitBreakerConfig.custom()
                .slidingWindowSize(3)
                .minimumNumberOfCalls(3)
                .waitDurationInOpenState(Duration.ofMillis(400))
                .permittedNumberOfCallsInHalfOpenState(1)
                .build();
        UserFavouritesClient client = client(Duration.ofSeconds(5), breaker);
        responseStatus = 503;

        for (int i = 0; i < 6; i++) {
            assertThat(client.favouritedMunicipalFacilityIds(USER, Set.of(FACILITY))).isEmpty();
        }

        assertThat(calls.get()).isEqualTo(3);
        assertThat(lookups("failure")).isEqualTo(3.0);
        assertThat(lookups("skipped")).isEqualTo(3.0);

        responseStatus = 200;
        responseBody = "{\"favouritedTargetIds\":[\"" + FACILITY + "\"]}";
        pause(Duration.ofMillis(600));

        assertThat(client.favouritedMunicipalFacilityIds(USER, Set.of(FACILITY))).containsExactly(FACILITY);
        assertThat(client.favouritedMunicipalFacilityIds(USER, Set.of(FACILITY))).containsExactly(FACILITY);
    }

    /**
     * The breaker takes its settings from application.yml by name. An instance the file does not name
     * would silently get the library defaults, which need 100 failed calls before they open.
     */
    @Test
    void productionConfiguresTheBreakerAndTheBudget() throws IOException {
        PropertySource<?> production = new YamlPropertySourceLoader()
                .load("application", new FileSystemResource("src/main/resources/application.yml"))
                .getFirst();
        new ApplicationContextRunner()
                .withInitializer(context -> context.getEnvironment().getPropertySources().addLast(production))
                .withConfiguration(AutoConfigurations.of(CircuitBreakerAutoConfiguration.class))
                .run(context -> {
                    CircuitBreakerConfig config = context.getBean(CircuitBreakerRegistry.class)
                            .circuitBreaker(UserFavouritesClient.RESILIENCE_INSTANCE)
                            .getCircuitBreakerConfig();
                    assertThat(config.getSlidingWindowSize()).isEqualTo(10);
                    assertThat(config.getMinimumNumberOfCalls()).isEqualTo(5);
                    assertThat(config.getWaitIntervalFunctionInOpenState().apply(1)).isEqualTo(30_000L);
                    assertThat(Binder.get(context.getEnvironment())
                                    .bind("parkio.user.client.lookup-budget", Duration.class)
                                    .get())
                            .isEqualTo(Duration.ofMillis(300));
                });
    }

    @Test
    void emptyInputReturnsEmptyWithoutCall() {
        Set<UUID> result = client().favouritedMunicipalFacilityIds(USER, Set.of());
        assertThat(result).isEmpty();
        assertThat(recorded.get()).isNull();
    }
}
