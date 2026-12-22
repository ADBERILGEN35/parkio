package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.support.StaticListableBeanFactory;
import org.springframework.boot.http.client.HttpClientSettings;
import org.springframework.web.client.HttpServerErrorException;
import org.springframework.web.client.RestClient;

/**
 * PC-1: the check before a person's return asks parking-service's internal search, which stores nothing about
 * them. Only a parking-service that does not have it yet (404) is asked on the public path, as before.
 */
class SmartReturnParkingClientTest {

    private static final String INTERNAL = "/internal/parking/spots/nearby";
    private static final String PUBLIC = "/api/v1/parking/spots/nearby";
    private static final String QUERY = "?lat=38.42&lng=27.14&radius=1000&limit=5";
    private static final UUID USER = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
    private static final UUID SPOT = UUID.fromString("00000000-0000-4000-8000-0000000000b2");

    /** "path?query user" of each request, in order. */
    private final List<String> requests = new CopyOnWriteArrayList<>();
    private final Map<String, Integer> statusByPath = new ConcurrentHashMap<>(Map.of(INTERNAL, 200, PUBLIC, 200));
    private HttpServer parkingService;
    private SmartReturnParkingClient client;

    @BeforeEach
    void start() throws IOException {
        parkingService = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        parkingService.createContext("/", exchange -> {
            requests.add(exchange.getRequestURI() + " " + exchange.getRequestHeaders().getFirst("X-User-Id"));
            int status = statusByPath.get(exchange.getRequestURI().getPath());
            byte[] body = (status == 200
                    ? "[{\"id\":\"" + SPOT + "\",\"addressText\":\"Main St\",\"status\":\"ACTIVE\","
                            + "\"expiresAt\":\"2026-12-23T10:00:00Z\"}]"
                    : "{\"code\":\"X\"}").getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(status, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        parkingService.start();
        client = new SmartReturnParkingClient(RestClient.builder(),
                new StaticListableBeanFactory().getBeanProvider(HttpClientSettings.class),
                "http://127.0.0.1:" + parkingService.getAddress().getPort(), "synthetic-test-only",
                Duration.ofSeconds(2), Duration.ofSeconds(5));
    }

    @AfterEach
    void stop() {
        parkingService.stop(0);
    }

    @Test
    void theHomeIsSearchedOnTheInternalPathWithoutTheUserId() {
        assertThat(client.searchNearby(USER, 38.42, 27.14, 1000, 5)).singleElement().satisfies(spot -> {
            assertThat(spot.id()).isEqualTo(SPOT);
            assertThat(spot.addressText()).isEqualTo("Main St");
        });

        assertThat(requests).containsExactly(INTERNAL + QUERY + " null");
    }

    @Test
    void aParkingServiceWithoutTheInternalSearchIsAskedOnThePublicPath() {
        statusByPath.put(INTERNAL, 404);

        assertThat(client.searchNearby(USER, 38.42, 27.14, 1000, 5)).hasSize(1);

        assertThat(requests).containsExactly(INTERNAL + QUERY + " null", PUBLIC + QUERY + " " + USER);
    }

    @Test
    void anyOtherFailureIsNotRepeatedOnThePublicPath() {
        statusByPath.put(INTERNAL, 503);

        assertThatThrownBy(() -> client.searchNearby(USER, 38.42, 27.14, 1000, 5))
                .isInstanceOf(HttpServerErrorException.class);

        assertThat(requests).containsExactly(INTERNAL + QUERY + " null");
    }
}
