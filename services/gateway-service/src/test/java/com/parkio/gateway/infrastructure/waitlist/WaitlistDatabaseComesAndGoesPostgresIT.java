package com.parkio.gateway.infrastructure.waitlist;

import static org.assertj.core.api.Assertions.assertThat;
import static org.awaitility.Awaitility.await;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import com.parkio.gateway.application.waitlist.WaitlistHasher;
import com.parkio.gateway.application.waitlist.WaitlistRateLimiter;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;
import reactor.core.publisher.Mono;

/**
 * One gateway, and the waitlist's real database behind it: it refuses the password when the gateway starts, takes it
 * later, drops a connection, falls silent for a while, and goes away at last.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
@ActiveProfiles("test")
class WaitlistDatabaseComesAndGoesPostgresIT {

    private static final String NEW_PASSWORD = "synthetic-new-password";
    /** What scripts/smoke-hosted-beta.sh asks to learn whether the waitlist is open. */
    private static final String MADE_UP = "made-up-link-of-the-smoke-test";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"));

    @LocalServerPort
    private int port;

    @Autowired
    private WaitlistAvailability waitlist;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private WaitlistHasher hasher;

    @Autowired
    private MeterRegistry meters;

    @MockitoBean
    private WaitlistRateLimiter rateLimiter;

    @DynamicPropertySource
    static void theGatewayHasTheNewPassword(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.driver-class-name", () -> "org.postgresql.Driver");
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", () -> NEW_PASSWORD);
    }

    @Test
    void theWaitlistIsServedWheneverItsDatabaseIsThere() throws Exception {
        when(rateLimiter.check(anyString(), anyString())).thenReturn(Mono.empty());
        when(rateLimiter.checkTokenAttempt(anyString())).thenReturn(Mono.empty());
        assertThat(signUp("first@example.test")).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        waitlist.tryAgain();
        assertThat(signUp("first@example.test")).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);

        try (Connection owner = DriverManager.getConnection(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword())) {
            owner.createStatement().execute(
                    "ALTER ROLE " + POSTGRES.getUsername() + " PASSWORD '" + NEW_PASSWORD + "'");
        }
        // The pool looks for the database in the background, up to five seconds apart, and a try waits two for it.
        awaitTheGaugeAtOne();
        assertThat(waitlist.isAvailable()).isTrue();
        assertThat(signUp("first@example.test")).isEqualTo(HttpStatus.ACCEPTED);
        assertThat(jdbc.queryForList("SELECT email FROM waitlist_interest", String.class))
                .containsExactly("first@example.test");
        assertThat(confirm(MADE_UP)).isEqualTo(HttpStatus.BAD_REQUEST);

        jdbc.update("UPDATE waitlist_interest SET verification_token_hash = ?", hasher.hashToken("first-link"));
        assertThat(confirmWhileTheConnectionBreaks("first-link")).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(confirm("first-link")).as("nothing was stored, the link still works").isEqualTo(HttpStatus.ACCEPTED);

        POSTGRES.getDockerClient().pauseContainerCmd(POSTGRES.getContainerId()).exec();
        waitlist.tryAgain();
        assertThat(gauge()).as("silent").isZero();
        POSTGRES.getDockerClient().unpauseContainerCmd(POSTGRES.getContainerId()).exec();
        awaitTheGaugeAtOne();

        POSTGRES.stop();
        assertThat(signUp("second@example.test")).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(confirm(MADE_UP)).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        waitlist.tryAgain();
        assertThat(gauge()).as("gone").isZero();
    }

    private void awaitTheGaugeAtOne() {
        await().atMost(Duration.ofSeconds(20)).until(() -> {
            waitlist.tryAgain();
            return gauge() == 1;
        });
    }

    private double gauge() {
        return meters.get("parkio.waitlist.available").gauge().value();
    }

    /** The confirmation waits for the row in the middle of its transaction, and there its connection is ended. */
    private HttpStatusCode confirmWhileTheConnectionBreaks(String link) throws SQLException {
        try (Connection owner = DriverManager.getConnection(
                        POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), NEW_PASSWORD);
                Statement statement = owner.createStatement()) {
            owner.setAutoCommit(false);
            statement.execute("SELECT 1 FROM waitlist_interest FOR UPDATE");
            CompletableFuture<HttpStatusCode> answer = CompletableFuture.supplyAsync(() -> confirm(link));
            await().atMost(Duration.ofSeconds(20)).until(() -> statement.executeQuery(
                    "SELECT pg_terminate_backend(pid) FROM pg_locks WHERE NOT granted").next());
            return answer.join();
        }
    }

    private HttpStatusCode signUp(String email) {
        return post("/api/v1/waitlist", Map.of("email", email, "source", "parkio.dev-landing", "consent", true,
                "consentTextVersion", "waitlist-consent-v1", "consentTimestamp", Instant.now().toString()));
    }

    private HttpStatusCode confirm(String link) {
        return post("/api/v1/waitlist/confirm", Map.of("token", link));
    }

    private HttpStatusCode post(String path, Map<String, Object> body) {
        return WebTestClient.bindToServer().baseUrl("http://127.0.0.1:" + port)
                .responseTimeout(Duration.ofSeconds(30)).build()
                .post().uri(path)
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(body)
                .exchange().returnResult(Void.class).getStatus();
    }
}
