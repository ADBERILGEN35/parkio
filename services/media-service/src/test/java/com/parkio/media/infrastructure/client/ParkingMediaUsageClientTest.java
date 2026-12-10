package com.parkio.media.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.media.application.port.SpotMediaUsage.UsageUnknownException;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

/**
 * The parking-service answer is stubbed with a local HTTP server. Only a complete, well-formed 200
 * counts; everything else must throw, because the caller then keeps the photos.
 */
class ParkingMediaUsageClientTest {

    private static final String SECRET = "test-internal-secret";
    private static final UUID USED = UUID.fromString("00000000-0000-0000-0000-00000000000a");
    private static final UUID FREE = UUID.fromString("00000000-0000-0000-0000-00000000000b");

    private HttpServer server;
    private final AtomicReference<Answer> answer = new AtomicReference<>();
    private final AtomicReference<String> requestBody = new AtomicReference<>();
    private final AtomicReference<String> authHeader = new AtomicReference<>();
    private ParkingMediaUsageClient client;

    private record Answer(int status, String body, long delayMillis) {
    }

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/parking/media-usage", exchange -> {
            requestBody.set(new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
            authHeader.set(exchange.getRequestHeaders().getFirst("X-Gateway-Auth"));
            Answer current = answer.get();
            try {
                Thread.sleep(current.delayMillis());
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            byte[] bytes = current.body().getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(current.status(), bytes.length == 0 ? -1 : bytes.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(bytes);
            }
        });
        server.start();
        client = new ParkingMediaUsageClient(new ObjectMapper(),
                "http://127.0.0.1:" + server.getAddress().getPort(), SECRET,
                Duration.ofSeconds(1), Duration.ofMillis(500));
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @Test
    void aClearAnswerNamesTheUsedPhotosAndSendsTheInternalSecret() {
        answer.set(new Answer(200, "{\"inUse\":[\"" + USED + "\"]}", 0));

        assertThat(client.inUse(List.of(USED, FREE))).containsExactly(USED);
        assertThat(authHeader.get()).isEqualTo(SECRET);
        assertThat(requestBody.get()).contains("\"mediaIds\"", USED.toString(), FREE.toString());
    }

    @Test
    void anEmptyListMeansNoAskedPhotoIsUsed() {
        answer.set(new Answer(200, "{\"inUse\":[]}", 0));

        assertThat(client.inUse(List.of(USED, FREE))).isEmpty();
    }

    @Test
    void anOlderParkingServiceWithoutTheEndpointIsNoAnswer() {
        answer.set(new Answer(404, "{\"code\":\"NOT_FOUND\"}", 0));

        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);
    }

    @Test
    void aServerErrorIsNoAnswer() {
        answer.set(new Answer(503, "{\"code\":\"SERVICE_UNAVAILABLE\"}", 0));

        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);
    }

    @Test
    void aTimeoutIsNoAnswer() {
        answer.set(new Answer(200, "{\"inUse\":[]}", 2_000));

        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);
    }

    @Test
    void anUnreachableParkingServiceIsNoAnswer() {
        server.stop(0);

        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);
    }

    @Test
    void anAnswerWithoutTheListIsNoAnswer() {
        answer.set(new Answer(200, "{}", 0));
        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);

        answer.set(new Answer(200, "{\"inUse\":null}", 0));
        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);

        answer.set(new Answer(200, "", 0));
        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);
    }

    @Test
    void aTruncatedOrMalformedAnswerIsNoAnswer() {
        answer.set(new Answer(200, "{\"inUse\":[\"" + USED, 0));
        assertThatThrownBy(() -> client.inUse(List.of(USED))).isInstanceOf(UsageUnknownException.class);

        answer.set(new Answer(200, "{\"inUse\":[\"not-an-id\"]}", 0));
        assertThatThrownBy(() -> client.inUse(List.of(USED))).isInstanceOf(UsageUnknownException.class);
    }

    @Test
    void anAnswerNamingAnIdThatWasNotAskedIsNoAnswer() {
        answer.set(new Answer(200, "{\"inUse\":[\"" + UUID.randomUUID() + "\"]}", 0));

        assertThatThrownBy(() -> client.inUse(List.of(FREE))).isInstanceOf(UsageUnknownException.class);
    }
}
