package com.parkio.parking.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.parking.application.port.ModerationSpotHolds.AskedSpot;
import com.parkio.parking.application.port.ModerationSpotHolds.HoldsUnknownException;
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
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.web.client.RestClient;

/** Only a complete 200 is an answer: everything else must throw, because the caller then keeps the spots. */
class ModerationSpotHoldsClientTest {

    private static final String SECRET = "test-internal-secret";
    private static final UUID HELD = UUID.fromString("00000000-0000-0000-0000-00000000000a");
    private static final UUID FREE = UUID.fromString("00000000-0000-0000-0000-00000000000b");

    private static final UUID PHOTO = UUID.fromString("00000000-0000-0000-0000-0000000000aa");
    private static final List<AskedSpot> BOTH = List.of(new AskedSpot(HELD, PHOTO), new AskedSpot(FREE, null));

    private record Answer(int status, String body, long delayMillis) {
    }

    private final AtomicReference<Answer> answer = new AtomicReference<>();
    private final AtomicReference<String> request = new AtomicReference<>();
    private HttpServer server;
    private ModerationSpotHoldsClient client;

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/internal/moderation/spot-holds", exchange -> {
            request.set(exchange.getRequestMethod() + " " + exchange.getRequestHeaders().getFirst("X-Gateway-Auth")
                    + " " + new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.UTF_8));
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
        client = new ModerationSpotHoldsClient(RestClient.builder(),
                "http://127.0.0.1:" + server.getAddress().getPort(), SECRET,
                Duration.ofSeconds(1), Duration.ofMillis(500));
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
    }

    @Test
    void aClearAnswerNamesTheHeldSpotsAndTheQuestionCarriesTheInternalSecret() {
        answer.set(new Answer(200, "{\"held\":[\"" + HELD + "\"]}", 0));

        assertThat(client.heldSpots(BOTH)).containsExactly(HELD);
        assertThat(request.get()).isEqualTo("POST " + SECRET + " {\"spots\":[{\"spotId\":\"" + HELD
                + "\",\"mediaId\":\"" + PHOTO + "\"},{\"spotId\":\"" + FREE + "\",\"mediaId\":null}]}");

        answer.set(new Answer(200, "{\"held\":[]}", 0));
        assertThat(client.heldSpots(BOTH)).isEmpty();
    }

    /** 404: a moderation-service image from before the endpoint. */
    @ParameterizedTest
    @CsvSource(delimiter = '|', quoteCharacter = '`', value = {
            "404 | {\"code\":\"NOT_FOUND\"}", "401 | {}", "503 | {}", "200 | {}", "200 | {\"held\":null}",
            "200 | {\"held\":[null]}", "200 | {\"held\":[\"not-an-id\"]}", "200 | {\"held\":[\"0000", "200 | ``",
            "200 | {\"held\":[\"00000000-0000-0000-0000-0000000000ff\"]}"})
    void anythingElseIsNoAnswer(int status, String body) {
        answer.set(new Answer(status, body, 0));

        assertThatThrownBy(() -> client.heldSpots(BOTH)).isInstanceOf(HoldsUnknownException.class);
    }

    @Test
    void aTimeoutAndAnUnreachableServiceAreNoAnswer() {
        answer.set(new Answer(200, "{\"held\":[]}", 2_000));
        assertThatThrownBy(() -> client.heldSpots(BOTH)).isInstanceOf(HoldsUnknownException.class);

        server.stop(0);
        assertThatThrownBy(() -> client.heldSpots(BOTH)).isInstanceOf(HoldsUnknownException.class);
    }
}
