package com.parkio.notification.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;
import static org.junit.jupiter.api.Assertions.assertTimeoutPreemptively;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import com.parkio.notification.domain.NotificationLocale;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ConnectException;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.boot.convert.ApplicationConversionService;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.web.client.RestClient;

/**
 * #721: the locale lookup that renders each notification is bounded. It runs in the Kafka listener's
 * transaction, so a user-service that never answers, or a connection that never opens, falls back to
 * the default locale ({@code tr}) within the connect or read timeout instead of holding the listener.
 * The client is built the way the service builds it: from its properties, by Spring.
 */
class UserLocaleClientTest {

    private static final UUID USER = UUID.fromString("00000000-0000-4000-8000-0000000000a1");
    private static final String SECRET = "synthetic-test-only";

    // The conversion service the application runs with, which reads "300ms" as a Duration.
    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withInitializer(context -> context.getBeanFactory()
                    .setConversionService(ApplicationConversionService.getSharedInstance()))
            .withUserConfiguration(UserLocaleClient.class)
            .withBean(RestClient.Builder.class, RestClient::builder)
            .withPropertyValues("parkio.gateway.internal-secret=" + SECRET);

    private final CountDownLatch release = new CountDownLatch(1);
    private final List<AutoCloseable> resources = new ArrayList<>();

    @AfterEach
    void stop() throws Exception {
        release.countDown();
        for (AutoCloseable resource : resources) {
            resource.close();
        }
    }

    @Test
    void answersWithTheUsersLocale() throws IOException {
        AtomicReference<String> path = new AtomicReference<>();
        AtomicReference<String> gatewayAuth = new AtomicReference<>();
        String baseUrl = server(exchange -> {
            path.set(exchange.getRequestURI().getPath());
            gatewayAuth.set(exchange.getRequestHeaders().getFirst("X-Gateway-Auth"));
            respond(exchange, "{\"preferredLocale\":\"en\"}");
        });

        runner.withPropertyValues("parkio.notification.user-service.base-url=" + baseUrl)
                .run(context -> assertThat(context.getBean(UserLocaleClient.class).resolvePreferredLocale(USER))
                        .isEqualTo(NotificationLocale.EN));

        assertThat(path.get()).isEqualTo("/internal/users/" + USER + "/preferred-locale");
        assertThat(gatewayAuth.get()).isEqualTo(SECRET);
    }

    @Test
    void aUserServiceThatNeverAnswersFallsBackWithinTheReadTimeout() throws IOException {
        String baseUrl = server(exchange -> {
            awaitRelease();
            respond(exchange, "{\"preferredLocale\":\"en\"}");
        });

        runner.withPropertyValues(
                        "parkio.notification.user-service.base-url=" + baseUrl,
                        "parkio.notification.user-service.read-timeout=300ms")
                .run(context -> {
                    UserLocaleClient client = context.getBean(UserLocaleClient.class);
                    assertThat(assertTimeoutPreemptively(Duration.ofMillis(1500),
                            () -> client.resolvePreferredLocale(USER)))
                            .isEqualTo(NotificationLocale.DEFAULT);
                });
    }

    @Test
    void aConnectionThatNeverOpensFallsBackWithinTheConnectTimeout() throws IOException {
        String baseUrl = "http://127.0.0.1:" + listenerThatAcceptsNoMoreConnections();

        // The read timeout (2s) is past the deadline: only the connect timeout can end the call in time.
        runner.withPropertyValues(
                        "parkio.notification.user-service.base-url=" + baseUrl,
                        "parkio.notification.user-service.connect-timeout=200ms",
                        "parkio.notification.user-service.read-timeout=2s")
                .run(context -> {
                    UserLocaleClient client = context.getBean(UserLocaleClient.class);
                    assertThat(assertTimeoutPreemptively(Duration.ofMillis(1500),
                            () -> client.resolvePreferredLocale(USER)))
                            .isEqualTo(NotificationLocale.DEFAULT);
                });
    }

    @Test
    void theLookupIsBoundedWhenNoTimeoutIsConfigured() throws IOException {
        String baseUrl = server(exchange -> {
            awaitRelease();
            respond(exchange, "{\"preferredLocale\":\"en\"}");
        });

        runner.withPropertyValues("parkio.notification.user-service.base-url=" + baseUrl)
                .run(context -> {
                    UserLocaleClient client = context.getBean(UserLocaleClient.class);
                    assertThat(assertTimeoutPreemptively(Duration.ofSeconds(4),
                            () -> client.resolvePreferredLocale(USER)))
                            .isEqualTo(NotificationLocale.DEFAULT);
                });
    }

    @Test
    void aFallbackIsLoggedAsAWarningWithoutAStackTrace() throws IOException {
        String baseUrl = server(exchange -> {
            exchange.sendResponseHeaders(503, -1);
            exchange.close();
        });
        Logger logger = (Logger) LoggerFactory.getLogger(UserLocaleClient.class);
        ListAppender<ILoggingEvent> logged = new ListAppender<>();
        logged.start();
        logger.addAppender(logged);
        resources.add(() -> logger.detachAppender(logged));

        runner.withPropertyValues("parkio.notification.user-service.base-url=" + baseUrl)
                .run(context -> assertThat(context.getBean(UserLocaleClient.class).resolvePreferredLocale(USER))
                        .isEqualTo(NotificationLocale.DEFAULT));

        assertThat(logged.list).singleElement().satisfies(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getFormattedMessage()).contains(USER.toString()).contains("rendering in tr");
            assertThat(event.getThrowableProxy()).as("no stack trace").isNull();
        });
    }

    @Test
    void anUnboundedTimeoutIsRefusedAtStartup() {
        for (String timeout : List.of("connect-timeout=0s", "read-timeout=0s", "connect-timeout=3s", "read-timeout=3s")) {
            runner.withPropertyValues("parkio.notification.user-service." + timeout)
                    .run(context -> assertThat(context).as(timeout).getFailure().rootCause()
                            .hasMessageContaining("must be greater than 0 and at most PT2S"));
        }
    }

    /** A local user-service stand-in; returns its base URL. */
    private String server(com.sun.net.httpserver.HttpHandler handler) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", handler);
        server.start();
        resources.add(() -> server.stop(0));
        return "http://127.0.0.1:" + server.getAddress().getPort();
    }

    /**
     * A port whose accept queue is full, so the kernel drops each new connection attempt and a connect
     * gets no answer. Skips the test where the platform does not behave that way: some refuse the
     * connection instead (Windows), others still open it.
     */
    private int listenerThatAcceptsNoMoreConnections() throws IOException {
        ServerSocket listener = new ServerSocket(0, 1, InetAddress.getLoopbackAddress());
        resources.add(listener);
        for (int i = 0; i < 8; i++) {
            Socket filler = new Socket();
            resources.add(filler);
            try {
                filler.connect(listener.getLocalSocketAddress(), 200);
            } catch (SocketTimeoutException queueFull) {
                return listener.getLocalPort();
            } catch (ConnectException refused) {
                assumeTrue(false, "this platform refuses connections to a listener with a full accept queue");
            }
        }
        assumeTrue(false, "this platform still opens connections to a listener with a full accept queue");
        return -1;
    }

    private void awaitRelease() {
        try {
            release.await(10, TimeUnit.SECONDS);
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
    }

    private static void respond(com.sun.net.httpserver.HttpExchange exchange, String json) throws IOException {
        byte[] body = json.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(200, body.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(body);
        }
    }
}
