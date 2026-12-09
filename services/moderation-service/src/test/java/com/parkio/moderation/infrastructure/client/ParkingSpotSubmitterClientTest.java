package com.parkio.moderation.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.moderation.application.port.SpotSubmitterCheck;
import com.parkio.moderation.domain.exception.ModerationErrorCode;
import com.parkio.moderation.domain.exception.ModerationException;
import com.parkio.moderation.infrastructure.web.CorrelationIdFilter;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.http.converter.json.MappingJackson2HttpMessageConverter;
import org.springframework.web.client.RestClient;

/**
 * Wire-level tests for {@link ParkingSpotSubmitterClient} against a local HTTP server (#808): the
 * shared {@code X-Gateway-Auth} secret, the user in {@code X-User-Id} and the bound
 * {@code X-Correlation-Id} are sent; the yes or no is returned; an unknown spot is nobody's; and
 * every other outcome fails closed with {@code PARKING_UNAVAILABLE}.
 */
class ParkingSpotSubmitterClientTest {

    private static final String SECRET = "test-internal-secret";

    private HttpServer server;
    private final AtomicReference<RecordedRequest> recorded = new AtomicReference<>();
    private volatile int responseStatus = 200;
    private volatile String responseBody = "{}";

    private record RecordedRequest(String path, String gatewayAuth, String userId, String correlationId) {
    }

    @BeforeEach
    void startServer() throws IOException {
        server = HttpServer.create(new InetSocketAddress("localhost", 0), 0);
        server.createContext("/", exchange -> {
            recorded.set(new RecordedRequest(
                    exchange.getRequestURI().getPath(),
                    exchange.getRequestHeaders().getFirst("X-Gateway-Auth"),
                    exchange.getRequestHeaders().getFirst("X-User-Id"),
                    exchange.getRequestHeaders().getFirst(CorrelationIdFilter.HEADER)));
            byte[] body = responseBody.getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().set("Content-Type", "application/json");
            exchange.sendResponseHeaders(responseStatus, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        server.start();
    }

    @AfterEach
    void stopServer() {
        server.stop(0);
        MDC.remove(CorrelationIdFilter.MDC_KEY);
    }

    /** Reads JSON with Jackson 2, like the builder Spring Boot injects (preferred-json-mapper: jackson2). */
    @SuppressWarnings("removal")
    private static RestClient.Builder jackson2Builder() {
        return RestClient.builder()
                .configureMessageConverters(converters -> converters.registerDefaults()
                        .withJsonConverter(new MappingJackson2HttpMessageConverter()));
    }

    private ParkingSpotSubmitterClient client() {
        return new ParkingSpotSubmitterClient(jackson2Builder(),
                "http://localhost:" + server.getAddress().getPort(),
                SECRET, Duration.ofSeconds(1), Duration.ofSeconds(2));
    }

    @Test
    void asksParkingServiceWithTheSecretTheUserAndTheCorrelationId() {
        UUID spotId = UUID.randomUUID();
        UUID moderator = UUID.randomUUID();
        responseBody = "{\"spotId\":\"%s\",\"submittedByUser\":true}".formatted(spotId);
        MDC.put(CorrelationIdFilter.MDC_KEY, "trace-808");

        assertThat(client().isSubmittedBy(spotId, moderator)).isTrue();

        RecordedRequest request = recorded.get();
        assertThat(request.path()).isEqualTo("/internal/parking/spots/" + spotId + "/submitter-check");
        assertThat(request.gatewayAuth()).isEqualTo(SECRET);
        assertThat(request.userId()).isEqualTo(moderator.toString());
        assertThat(request.correlationId()).isEqualTo("trace-808");
    }

    @Test
    void anotherUsersSpotIsNotTheirs() {
        responseBody = "{\"spotId\":\"%s\",\"submittedByUser\":false}".formatted(UUID.randomUUID());

        assertThat(client().isSubmittedBy(UUID.randomUUID(), UUID.randomUUID())).isFalse();
    }

    @Test
    void aSpotParkingServiceDoesNotKnowIsNobodys() {
        responseStatus = 404;
        responseBody = "{\"code\":\"SPOT_NOT_FOUND\",\"message\":\"Spot not found.\"}";

        assertThat(client().isSubmittedBy(UUID.randomUUID(), UUID.randomUUID())).isFalse();
    }

    @Test
    void aNotFoundWithoutTheSpotCodeFailsClosed() {
        // For example a parking-service image without the endpoint: it must not read as "not theirs".
        responseStatus = 404;
        responseBody = "{\"code\":\"NOT_FOUND\"}";

        assertUnavailable(client(), SpotSubmitterCheck.FailureKind.NOT_FOUND_WITHOUT_CODE);
    }

    @Test
    void anAnswerWithoutTheFieldFailsClosed() {
        responseBody = "{\"spotId\":\"%s\"}".formatted(UUID.randomUUID());

        assertUnavailable(client(), SpotSubmitterCheck.FailureKind.INVALID_ANSWER);
    }

    @Test
    void aServerErrorFailsClosed() {
        responseStatus = 500;
        responseBody = "{\"code\":\"INTERNAL_ERROR\"}";

        assertUnavailable(client(), SpotSubmitterCheck.FailureKind.SERVER_ERROR);
    }

    @Test
    void aRefusedSharedSecretFailsClosedAsAClientError() {
        responseStatus = 401;
        responseBody = "{\"code\":\"UNAUTHORIZED\"}";

        assertUnavailable(client(), SpotSubmitterCheck.FailureKind.CLIENT_ERROR);
    }

    @Test
    void anUnreachableParkingServiceFailsClosed() {
        int port = server.getAddress().getPort();
        server.stop(0);
        ParkingSpotSubmitterClient client = new ParkingSpotSubmitterClient(jackson2Builder(),
                "http://localhost:" + port, SECRET, Duration.ofMillis(250), Duration.ofMillis(250));

        assertUnavailable(client, SpotSubmitterCheck.FailureKind.UNREACHABLE);
    }

    private static void assertUnavailable(ParkingSpotSubmitterClient client, SpotSubmitterCheck.FailureKind kind) {
        assertThatThrownBy(() -> client.isSubmittedBy(UUID.randomUUID(), UUID.randomUUID()))
                .isInstanceOf(SpotSubmitterCheck.Unavailable.class)
                .satisfies(e -> {
                    assertThat(((ModerationException) e).errorCode()).isEqualTo(ModerationErrorCode.PARKING_UNAVAILABLE);
                    assertThat(((SpotSubmitterCheck.Unavailable) e).kind()).isEqualTo(kind);
                });
    }
}
