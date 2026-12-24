package com.parkio.gateway.infrastructure.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.awaitility.Awaitility.await;

import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.platform.dns.LoopbackPorts;
import com.parkio.platform.dns.StubDns;
import com.parkio.platform.dns.StubRedis;
import com.sun.net.httpserver.HttpServer;
import io.netty.resolver.dns.DnsServerAddressStreamProvider;
import io.netty.resolver.dns.SingletonDnsServerAddressStreamProvider;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.concurrent.Callable;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.Bean;
import org.springframework.data.redis.core.ReactiveStringRedisTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.web.reactive.function.client.WebClient;
import org.springframework.web.reactive.function.client.WebClientRequestException;

/**
 * A container that is replaced can come back with another address. Every client of the gateway has to follow within
 * seconds, although the name server says that an address may be kept for ten minutes, as Docker's does.
 *
 * <p>Two servers stand for the container before and after: the same port on 127.0.0.1 and on 127.0.0.2. Every client
 * is used once, then the first address goes away and the name server gives the second one.
 */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "parkio.gateway.public-surface.public-explore-enabled=true")
@ActiveProfiles("test")
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class ReplacedContainerAddressTest {

    private static final String BEFORE = "127.0.0.1";
    private static final String AFTER = "127.0.0.2";
    private static final String[] HOSTS = {"parking.test", "auth.test", "user.test", "redis.test"};
    /** Far below the ten minutes of the name server; above the clients' own limit and Lettuce's reconnect pauses. */
    private static final Duration FOLLOWS_WITHIN = Duration.ofSeconds(20);

    private static final StubDns DNS;
    private static final Containers CONTAINERS;

    static {
        try {
            DNS = new StubDns();
            CONTAINERS = Containers.start();
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }

    @LocalServerPort private int port;
    @Autowired private SessionEpochClient sessionEpochs;
    @Autowired private UserStatusClient userStatuses;
    @Autowired private ReactiveStringRedisTemplate redis;
    @Autowired private WebClient.Builder anyWebClient;

    @DynamicPropertySource
    static void useNamesInsteadOfAddresses(DynamicPropertyRegistry registry) {
        registry.add("PARKIO_PARKING_SERVICE_URI", () -> "http://parking.test:" + CONTAINERS.httpPort());
        registry.add("PARKIO_AUTH_SERVICE_URI", () -> "http://auth.test:" + CONTAINERS.httpPort());
        registry.add("PARKIO_USER_SERVICE_URI", () -> "http://user.test:" + CONTAINERS.httpPort());
        registry.add("spring.data.redis.host", () -> "redis.test");
        registry.add("spring.data.redis.port", CONTAINERS::redisPort);
    }

    @TestConfiguration
    static class NameServer {
        @Bean
        DnsServerAddressStreamProvider nameServer() {
            return new SingletonDnsServerAddressStreamProvider(DNS.address());
        }
    }

    @BeforeAll
    void useEveryClientThenReplaceTheContainers() throws IOException {
        for (String host : HOSTS) {
            DNS.answer(host, BEFORE);
        }
        assertThat(routed()).isEqualTo(BEFORE);
        assertThat(sessionEpoch()).isEqualTo(BEFORE);
        assertThat(userStatus()).isEqualTo(BEFORE);
        assertThat(fromRedis()).isEqualTo(BEFORE);

        CONTAINERS.stopBefore();
        for (String host : HOSTS) {
            DNS.answer(host, AFTER);
        }
    }

    @AfterAll
    static void stopEverything() throws IOException {
        CONTAINERS.stopAfter();
        DNS.close();
    }

    @Test
    void aRouteFollows() {
        assertFollows(this::routed);
    }

    @Test
    void theSessionEpochLookupFollows() {
        assertFollows(this::sessionEpoch);
    }

    @Test
    void theAccountStatusLookupFollows() {
        assertFollows(this::userStatus);
    }

    @Test
    void theRateLimitersRedisFollows() {
        assertFollows(this::fromRedis);
    }

    /** While a container is being replaced its name does not exist for a moment; that answer must not be kept. */
    @Test
    void aNameThatWasMissingForAMomentIsAskedForAgainAtOnce() {
        WebClient client = anyWebClient.clone().baseUrl("http://late.test:" + CONTAINERS.httpPort()).build();
        assertThatThrownBy(() -> get(client, "/any"))
                .isInstanceOf(WebClientRequestException.class).hasMessageContaining("Failed to resolve 'late.test'");

        DNS.answer("late.test", AFTER);

        assertThat(get(client, "/any")).isEqualTo(AFTER);
    }

    private static void assertFollows(Callable<String> servedBy) {
        await().atMost(FOLLOWS_WITHIN).pollInterval(Duration.ofMillis(250)).ignoreExceptions()
                .untilAsserted(() -> assertThat(servedBy.call()).isEqualTo(AFTER));
    }

    private String routed() {
        return get(WebClient.create("http://127.0.0.1:" + port), "/api/v1/public/explore/facilities");
    }

    private String sessionEpoch() {
        long answered = sessionEpochs.fetchCurrentEpoch("synthetic-user").block();
        return answered == lastNumberOf(AFTER) ? AFTER : BEFORE;
    }

    private static long lastNumberOf(String address) {
        return Long.parseLong(address.substring(address.lastIndexOf('.') + 1));
    }

    private String userStatus() {
        return userStatuses.fetchStatus("synthetic-user").block().status();
    }

    private String fromRedis() {
        return redis.opsForValue().get("address").block(Duration.ofSeconds(5));
    }

    private static String get(WebClient client, String path) {
        return client.get().uri(path).retrieve().bodyToMono(String.class).block(Duration.ofSeconds(10));
    }

    /** One HTTP server and one Redis at each of the two addresses, on the same two ports. */
    private record Containers(int httpPort, HttpServer httpBefore, HttpServer httpAfter,
                              int redisPort, StubRedis redisBefore, StubRedis redisAfter) {

        static Containers start() throws IOException {
            int httpPort = LoopbackPorts.freeOn(BEFORE, AFTER);
            HttpServer httpBefore = http(BEFORE, httpPort);
            HttpServer httpAfter = http(AFTER, httpPort);
            int redisPort = LoopbackPorts.freeOn(BEFORE, AFTER);
            return new Containers(httpPort, httpBefore, httpAfter,
                    redisPort, new StubRedis(BEFORE, redisPort), new StubRedis(AFTER, redisPort));
        }

        void stopBefore() throws IOException {
            httpBefore.stop(0);
            redisBefore.close();
        }

        void stopAfter() throws IOException {
            httpAfter.stop(0);
            redisAfter.close();
        }

        /** Answers with its address; the two internal lookups read it from a field they know. */
        private static HttpServer http(String address, int port) throws IOException {
            HttpServer server = HttpServer.create(new InetSocketAddress(address, port), 0);
            server.createContext("/", exchange -> {
                String path = exchange.getRequestURI().getPath();
                String body = address;
                if (path.endsWith("/session-epoch")) {
                    body = "{\"userId\":\"synthetic-user\",\"sessionEpoch\":" + lastNumberOf(address) + "}";
                } else if (path.endsWith("/status")) {
                    body = "{\"userId\":\"synthetic-user\",\"status\":\"" + address + "\"}";
                }
                byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
                exchange.getResponseHeaders().add("Content-Type",
                        body.startsWith("{") ? "application/json" : "text/plain");
                exchange.sendResponseHeaders(200, bytes.length);
                exchange.getResponseBody().write(bytes);
                exchange.close();
            });
            server.start();
            return server;
        }
    }
}
