package com.parkio.notification.infrastructure.smartreturn;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.io.UncheckedIOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Properties;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.config.YamlPropertiesFactoryBean;
import org.springframework.boot.restclient.test.autoconfigure.AutoConfigureMockRestServiceServer;
import org.springframework.boot.restclient.test.autoconfigure.RestClientTest;
import org.springframework.core.io.FileSystemResource;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

/**
 * #796: the claim's instant round-trips through notification-service's own HTTP client setup: Spring Boot's
 * {@code RestClient.Builder}, with the JSON settings of the production {@code application.yml}. The client
 * reads {@code claimedAt}, ignores a field it does not know, and sends {@code claimedAt} back exactly.
 * {@link SmartReturnUserClientTest} covers the same calls on a plain builder. The calls go over the client's own
 * transport to a loopback user-service.
 */
@RestClientTest(SmartReturnUserClient.class)
@AutoConfigureMockRestServiceServer(enabled = false)
class SmartReturnUserClientRestClientTest {

    private static final List<String> REQUESTS = new CopyOnWriteArrayList<>();
    private static final HttpServer USER_SERVICE = startUserService();

    private static final Path PRODUCTION_CONFIG = Path.of("src/main/resources/application.yml");
    private static final UUID USER = UUID.fromString("00000000-0000-4000-8000-0000000796a1");

    /**
     * On the test classpath the test {@code application.yml} hides the production one, so the slice takes the
     * production file's JSON and HTTP converter settings from it directly.
     */
    @DynamicPropertySource
    static void productionJsonSettings(DynamicPropertyRegistry registry) {
        if (!Files.isRegularFile(PRODUCTION_CONFIG)) {
            throw new IllegalStateException("Production config not found: " + PRODUCTION_CONFIG.toAbsolutePath());
        }
        YamlPropertiesFactoryBean yaml = new YamlPropertiesFactoryBean();
        yaml.setResources(new FileSystemResource(PRODUCTION_CONFIG));
        Properties production = yaml.getObject();
        // YAML booleans stay Booleans, which Properties.stringPropertyNames() would leave out.
        List<String> jsonSettings = production.keySet().stream()
                .map(String::valueOf)
                .filter(name -> name.startsWith("spring.jackson") || name.startsWith("spring.http.converters."))
                .sorted()
                .toList();
        if (jsonSettings.stream().noneMatch(name -> name.startsWith("spring.jackson"))) {
            throw new IllegalStateException("No Jackson settings found in " + PRODUCTION_CONFIG);
        }
        jsonSettings.forEach(name -> registry.add(name, () -> production.getProperty(name)));
        registry.add("parkio.smart-return.user-service.base-url",
                () -> "http://127.0.0.1:" + USER_SERVICE.getAddress().getPort());
    }

    @AfterAll
    static void stopUserService() {
        USER_SERVICE.stop(0);
    }

    /** Answers the claim with one candidate, which carries a field this client does not know, and the completion. */
    private static HttpServer startUserService() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
            server.createContext("/", exchange -> {
                REQUESTS.add(exchange.getRequestMethod() + " " + exchange.getRequestURI());
                byte[] body = exchange.getRequestURI().getPath().endsWith("/due-return-checks")
                        ? """
                        [{"userId": "%s", "homeLatitude": 38.4237, "homeLongitude": 27.1428, "homeLabel": "Konak",
                          "radiusMeters": 1000, "expectedReturnAt": "2026-12-03T15:30:00Z", "claimRetried": false,
                          "claimedAt": "2026-12-03T15:15:00.987654Z", "addedLater": "ignored"}]
                        """.formatted(USER).getBytes(StandardCharsets.UTF_8)
                        : new byte[0];
                exchange.getResponseHeaders().add("Content-Type", "application/json");
                exchange.sendResponseHeaders(200, body.length == 0 ? -1 : body.length);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(body);
                }
            });
            server.start();
            return server;
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }

    @Autowired
    SmartReturnUserClient client;

    @Test
    void readsTheClaimIgnoringAnUnknownFieldAndSendsItBackExactly() {
        // A newer user-service may add fields this client does not know; "addedLater" is one.
        List<SmartReturnUserClient.ReturnCheckCandidate> due =
                client.claimDueReturnChecks(Instant.parse("2026-12-03T15:15:00.987654789Z"), 100);
        assertThat(due).singleElement().satisfies(candidate -> {
            assertThat(candidate.userId()).isEqualTo(USER);
            assertThat(candidate.claimedAt()).isEqualTo(Instant.parse("2026-12-03T15:15:00.987654Z"));
        });
        client.completeReturnCheck(USER, due.get(0).claimedAt(), true, Instant.parse("2026-12-03T15:16:30Z"));

        assertThat(REQUESTS).containsExactly(
                "POST /internal/users/smart-return/due-return-checks?now=2026-12-03T15:15:00.987654789Z&limit=100",
                "POST /internal/users/smart-return/" + USER
                        + "/return-check-completed?claimedAt=2026-12-03T15:15:00.987654Z"
                        + "&notificationSent=true&completedAt=2026-12-03T15:16:30Z");
    }
}
