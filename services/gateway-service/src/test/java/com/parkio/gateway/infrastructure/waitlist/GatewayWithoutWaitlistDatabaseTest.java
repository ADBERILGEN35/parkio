package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import com.zaxxer.hikari.HikariDataSource;
import io.micrometer.core.instrument.MeterRegistry;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.scheduling.config.ScheduledTaskHolder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.web.reactive.server.WebTestClient;

/** Only the waitlist uses the gateway's database: a gateway that starts without it serves everything else. */
@SpringBootTest(
        webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {
            "parkio.gateway.public-surface.public-explore-enabled=true",
            // Nothing listens on port 1, so both connections are refused at once.
            "spring.datasource.driver-class-name=org.postgresql.Driver",
            "spring.datasource.url=jdbc:postgresql://127.0.0.1:1/parkio_gateway",
            "spring.data.redis.port=1"})
@ActiveProfiles("test")
class GatewayWithoutWaitlistDatabaseTest {

    private static final HttpServer PARKING = parking();

    @LocalServerPort
    private int port;

    @Autowired
    private HikariDataSource pool;

    @Autowired
    private MeterRegistry meters;

    @Autowired
    private List<ScheduledTaskHolder> scheduled;

    private WebTestClient gateway;

    @DynamicPropertySource
    static void parkingService(DynamicPropertyRegistry registry) {
        registry.add("PARKIO_PARKING_SERVICE_URI", () -> "http://127.0.0.1:" + PARKING.getAddress().getPort());
    }

    @BeforeEach
    void connect() {
        gateway = WebTestClient.bindToServer().baseUrl("http://127.0.0.1:" + port)
                .responseTimeout(Duration.ofSeconds(30)).build();
    }

    @AfterAll
    static void stopParking() {
        PARKING.stop(0);
    }

    @Test
    void theRoutesAnswer() {
        gateway.get().uri("/api/v1/public/explore/facilities").exchange()
                .expectStatus().isOk()
                .expectBody(String.class).isEqualTo("from parking-service");
    }

    @Test
    void theGatewayIsReady() {
        gateway.get().uri("/actuator/health/readiness").exchange().expectStatus().isOk();
    }

    @Test
    void theWaitlistAnswers503InAFormThatThePageCanRead() {
        gateway.post().uri("/api/v1/waitlist")
                .header(HttpHeaders.ORIGIN, "http://localhost:3000")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue("{}")
                .exchange()
                .expectStatus().isEqualTo(HttpStatus.SERVICE_UNAVAILABLE)
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, "http://localhost:3000")
                .expectBody()
                .jsonPath("$.code").isEqualTo("SERVICE_UNAVAILABLE")
                .jsonPath("$.traceId").isNotEmpty();
    }

    @Test
    void whoMayNotReadTheListIsStillToldSo() {
        gateway.get().uri("/api/v1/waitlist/admin").exchange()
                .expectStatus().isUnauthorized()
                .expectBody().jsonPath("$.code").isEqualTo("MISSING_TOKEN");
    }

    @Test
    void theGatewaySaysSoAndLooksForTheDatabaseAgain() {
        assertThat(meters.get("parkio.waitlist.available").tag("application", "gateway-service").gauge().value())
                .isZero();
        assertThat(scheduled.stream().flatMap(holder -> holder.getScheduledTasks().stream()).map(Object::toString))
                .anyMatch(task -> task.endsWith("WaitlistAvailability.tryAgain"));
    }

    /** What it does: WaitlistAvailabilityTest.aDatabaseThatNeverAnswersDoesNotHoldTheStart. */
    @Test
    void theDriverDoesNotWaitForEver() {
        assertThat(pool.getDataSourceProperties()).containsEntry("socketTimeout", "30");
    }

    private static HttpServer parking() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", exchange -> {
                byte[] body = "from parking-service".getBytes(StandardCharsets.UTF_8);
                exchange.sendResponseHeaders(200, body.length);
                exchange.getResponseBody().write(body);
                exchange.close();
            });
            server.start();
            return server;
        } catch (IOException e) {
            throw new ExceptionInInitializerError(e);
        }
    }
}
