package com.parkio.gateway.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.security.JwtProperties;
import com.parkio.auth.infrastructure.security.JwtService;
import com.parkio.auth.infrastructure.security.RsaKeyProvider;
import com.parkio.gateway.GatewayServiceApplication;
import com.parkio.gateway.shared.GatewayHeaders;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.InputStream;
import java.math.BigInteger;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.interfaces.RSAPublicKey;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.Base64;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.cloud.gateway.filter.ratelimit.RateLimiter;
import org.springframework.cloud.gateway.filter.ratelimit.RedisRateLimiter;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.http.client.MultipartBodyBuilder;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import org.springframework.web.reactive.function.BodyInserters;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * What the edge decides about a request before a service is involved, through the live gateway
 * HTTP stack, against a loopback stub that stands in for the routed services and counts the
 * body bytes each request delivers. A route that carries JSON never hands a service more than
 * the small body limit, whether or not the request declares its length; the photo upload keeps
 * its large limit and its own response budget; and a forwarded header the edge proxy does not
 * own cannot move a request onto another route. Only the Redis rate limiter is stubbed (it
 * admits every request).
 */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, classes = GatewayServiceApplication.class)
@AutoConfigureWebTestClient(timeout = "PT30S")
@ActiveProfiles("test")
class EdgeRequestPolicyHttpIT {

    private static final int JSON_LIMIT = 64 * 1024;
    // Also bounds the routing client's first connection, so not too short for a cold start.
    private static final Duration RESPONSE_TIMEOUT = Duration.ofSeconds(3);
    private static final HttpServer STUB;
    private static final JwtService ISSUER;
    private static final String JWKS_JSON;
    /** Body bytes a routed service received, by the request's correlation id. */
    private static final Map<String, AtomicLong> serviceBodyBytes = new ConcurrentHashMap<>();
    /** How long a routed service takes to answer. */
    private static final AtomicLong serviceDelayMillis = new AtomicLong();

    static {
        try {
            JwtProperties jwt = new JwtProperties();
            jwt.setIssuer("parkio-auth-test");
            jwt.setAudience("parkio-api");
            jwt.setAccessTokenTtl(Duration.ofMinutes(15));
            jwt.setGenerateEphemeralKey(true);
            RsaKeyProvider keys = new RsaKeyProvider(jwt);
            ISSUER = new JwtService(jwt, keys, Clock.systemUTC(), new ObjectMapper());
            RSAPublicKey publicKey = keys.publicKey();
            JWKS_JSON = "{\"keys\":[{\"kty\":\"RSA\",\"kid\":\"" + keys.keyId()
                    + "\",\"use\":\"sig\",\"alg\":\"RS256\",\"n\":\"" + base64Url(publicKey.getModulus())
                    + "\",\"e\":\"" + base64Url(publicKey.getPublicExponent()) + "\"}]}";
            STUB = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            STUB.createContext("/", EdgeRequestPolicyHttpIT::handle);
            STUB.setExecutor(Executors.newCachedThreadPool(runnable -> {
                Thread thread = new Thread(runnable, "edge-request-policy-stub");
                thread.setDaemon(true);
                return thread;
            }));
            STUB.start();
        } catch (Exception ex) {
            throw new ExceptionInInitializerError(ex);
        }
    }

    @DynamicPropertySource
    static void stubs(DynamicPropertyRegistry registry) {
        String base = "http://127.0.0.1:" + STUB.getAddress().getPort();
        registry.add("parkio.security.jwt.jwks-uri", () -> base + "/api/v1/auth/.well-known/jwks.json");
        registry.add("parkio.gateway.session-epoch.base-url", () -> base);
        registry.add("parkio.gateway.user-status.base-url", () -> base);
        registry.add("PARKIO_AUTH_SERVICE_URI", () -> base);
        registry.add("PARKIO_MEDIA_SERVICE_URI", () -> base);
        registry.add("PARKIO_GATEWAY_DOWNSTREAM_RESPONSE_TIMEOUT", RESPONSE_TIMEOUT::toString);
        // As in production, where the gateway sits behind the edge proxy.
        registry.add("server.forward-headers-strategy", () -> "framework");
        registry.add("spring.datasource.url",
                () -> "jdbc:h2:mem:parkio_gateway_edge_request_policy_http_it;MODE=PostgreSQL;DATABASE_TO_LOWER=TRUE;DB_CLOSE_DELAY=-1");
    }

    @AfterAll
    static void stopStub() {
        STUB.stop(0);
    }

    @Autowired
    private WebTestClient webTestClient;

    @LocalServerPort
    private int port;

    @MockitoBean
    private RedisRateLimiter redisRateLimiter;

    private String requestId;

    @BeforeEach
    void admitEveryRequest() {
        when(redisRateLimiter.isAllowed(anyString(), anyString()))
                .thenReturn(Mono.just(new RateLimiter.Response(true, Map.of())));
        requestId = UUID.randomUUID().toString();
        serviceDelayMillis.set(0);
    }

    /** Both a routed service and the gateway's own waitlist controller sit behind the limit. */
    @ParameterizedTest
    @ValueSource(strings = {"/api/v1/auth/login", "/api/v1/waitlist"})
    void jsonBodyOverTheLimitIsRefusedBeforeAnythingReadsIt(String path) {
        webTestClient.post().uri(path)
                .contentType(MediaType.APPLICATION_JSON)
                .header(GatewayHeaders.CORRELATION_ID, requestId)
                .bodyValue(loginJson(JSON_LIMIT + 1))
                .exchange()
                .expectStatus().isEqualTo(413)
                .expectBody()
                .jsonPath("$.code").isEqualTo("REQUEST_REJECTED")
                .jsonPath("$.traceId").isEqualTo(requestId);

        assertThat(serviceBodyBytes).doesNotContainKey(requestId);
    }

    @Test
    void jsonBodyAtTheLimitReachesTheService() {
        webTestClient.post().uri("/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .header(GatewayHeaders.CORRELATION_ID, requestId)
                .bodyValue(loginJson(JSON_LIMIT))
                .exchange()
                .expectStatus().isOk();

        assertThat(serviceBodyBytes.get(requestId)).hasValue(JSON_LIMIT);
    }

    /** Sent without a Content-Length (chunked), so only counting the bytes can stop it. */
    @Test
    void streamedJsonBodyIsCutOffAtTheLimit() {
        String chunk = "a".repeat(30_000);

        webTestClient.post().uri("/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .header(GatewayHeaders.CORRELATION_ID, requestId)
                .body(Flux.just("{\"email\":\"", chunk, chunk, chunk), String.class)
                .exchange()
                .expectStatus().isEqualTo(413)
                .expectBody().jsonPath("$.code").isEqualTo("REQUEST_REJECTED");

        AtomicLong delivered = serviceBodyBytes.get(requestId);
        assertThat(delivered == null ? 0 : delivered.get()).isLessThanOrEqualTo(JSON_LIMIT);
    }

    @Test
    void photoUploadFarOverTheJsonLimitReachesMediaService() {
        byte[] photo = new byte[2 * 1024 * 1024];

        upload(photo).expectStatus().isOk();

        assertThat(serviceBodyBytes.get(requestId).get()).isGreaterThan(photo.length);
    }

    /**
     * media-service refuses a multipart request over 15 MB itself, so the gateway carries no more
     * than that to it. Only the request head is sent here: the declared length is enough to refuse.
     */
    @Test
    void photoUploadOverMediaServicesOwnRequestLimitIsRefusedOnItsDeclaredLength() throws IOException {
        long overTheLimit = 15L * 1024 * 1024 + 1;
        try (Socket socket = new Socket("127.0.0.1", port)) {
            socket.setSoTimeout(10_000);
            socket.getOutputStream().write(("POST /api/v1/media/upload HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                    + "Content-Type: multipart/form-data; boundary=photo\r\nContent-Length: " + overTheLimit
                    + "\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));

            String response = new String(socket.getInputStream().readAllBytes(), StandardCharsets.UTF_8);

            assertThat(response).startsWith("HTTP/1.1 413").contains("\"code\":\"FILE_TOO_LARGE\"");
        }
    }

    /**
     * The response budget also covers sending the request body, and a multi-megabyte photo on a
     * slow uplink takes longer than the budget every other route keeps.
     */
    @Test
    void photoUploadOutlivesTheResponseTimeoutThatOtherRoutesKeep() {
        serviceDelayMillis.set(RESPONSE_TIMEOUT.toMillis() * 3 / 2);

        upload(new byte[1024]).expectStatus().isOk();
        webTestClient.post().uri("/api/v1/auth/login")
                .contentType(MediaType.APPLICATION_JSON)
                .bodyValue(loginJson(128))
                .exchange()
                .expectStatus().isEqualTo(504);
    }

    /** The edge proxy sets the forwarded address, scheme and host; a prefix can only be the client's. */
    @Test
    void clientSuppliedForwardedPrefixCannotMoveARequestOntoAnotherRoute() {
        webTestClient.get().uri("/users")
                .header("X-Forwarded-Prefix", "/api/v1/admin")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token())
                .header(GatewayHeaders.CORRELATION_ID, requestId)
                .exchange()
                .expectStatus().isNotFound();

        assertThat(serviceBodyBytes).doesNotContainKey(requestId);
    }

    private WebTestClient.ResponseSpec upload(byte[] photo) {
        MultipartBodyBuilder parts = new MultipartBodyBuilder();
        parts.part("file", photo).filename("photo.jpg").contentType(MediaType.IMAGE_JPEG);
        return webTestClient.post().uri("/api/v1/media/upload")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + token())
                .header(GatewayHeaders.CORRELATION_ID, requestId)
                .body(BodyInserters.fromMultipartData(parts.build()))
                .exchange();
    }

    /** A login body of exactly {@code bytes} bytes: an oversized e-mail address, as an attacker would send. */
    private static String loginJson(int bytes) {
        String frame = "{\"email\":\"@parkio.example\",\"password\":\"synthetic\"}";
        return frame.replace("@", "a".repeat(bytes - frame.length()) + "@");
    }

    private static String token() {
        Instant now = Instant.now();
        AuthUser user = new AuthUser(UUID.randomUUID(), "synthetic@parkio.example",
                "synthetic-hash", AuthUserStatus.ACTIVE, null, true, now,
                null, null, null, EmailLocale.TR, 0,
                Set.of(new Role(UUID.randomUUID(), RoleName.USER)), now, null);
        return ISSUER.issue(user, null).token();
    }

    private static void handle(HttpExchange exchange) throws IOException {
        String path = exchange.getRequestURI().getPath();
        if (path.endsWith("/jwks.json")) {
            respond(exchange, JWKS_JSON);
        } else if (path.startsWith("/internal/auth/users/") && path.endsWith("/session-epoch")) {
            respond(exchange, "{\"userId\":\"" + path.split("/")[4] + "\",\"sessionEpoch\":0}");
        } else if (path.startsWith("/internal/users/") && path.endsWith("/status")) {
            respond(exchange, "{\"userId\":\"" + path.split("/")[3] + "\",\"status\":\"ACTIVE\"}");
        } else {
            routedService(exchange);
        }
    }

    /** The routed service: reads the whole body, as a servlet service would, then answers. */
    private static void routedService(HttpExchange exchange) throws IOException {
        AtomicLong received = serviceBodyBytes.computeIfAbsent(
                exchange.getRequestHeaders().getFirst(GatewayHeaders.CORRELATION_ID), id -> new AtomicLong());
        try (InputStream body = exchange.getRequestBody()) {
            byte[] chunk = new byte[8192];
            for (int read = body.read(chunk); read != -1; read = body.read(chunk)) {
                received.addAndGet(read);
            }
        } catch (IOException aborted) {
            // The gateway dropped the connection mid-body: there is nobody to answer.
            exchange.close();
            return;
        }
        try {
            Thread.sleep(serviceDelayMillis.get());
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        }
        respond(exchange, "{}");
    }

    private static void respond(HttpExchange exchange, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(200, bytes.length);
        exchange.getResponseBody().write(bytes);
        exchange.close();
    }

    private static String base64Url(BigInteger value) {
        byte[] bytes = value.toByteArray();
        int offset = bytes.length > 1 && bytes[0] == 0 ? 1 : 0;
        return Base64.getUrlEncoder().withoutPadding()
                .encodeToString(Arrays.copyOfRange(bytes, offset, bytes.length));
    }
}
