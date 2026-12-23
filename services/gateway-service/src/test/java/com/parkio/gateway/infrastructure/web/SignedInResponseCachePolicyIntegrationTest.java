package com.parkio.gateway.infrastructure.web;

import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.security.AuthenticatedUser;
import com.parkio.gateway.infrastructure.security.JwtTokenValidator;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.cloud.gateway.filter.ratelimit.RateLimiter;
import org.springframework.cloud.gateway.filter.ratelimit.RedisRateLimiter;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import reactor.core.publisher.Mono;

/** X-18, over HTTP and through the routes: a stub answers for the user and the parking service. */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "parkio.gateway.public-surface.public-explore-enabled=true",
        "parkio.gateway.request-body.max-size=1KB"})
@AutoConfigureWebTestClient(timeout = "PT30S")
@ActiveProfiles("test")
class SignedInResponseCachePolicyIntegrationTest {

    private static final String POLICY = "private, no-store";
    private static final String TOKEN = "signed-in-cache-policy-token";
    private static final String USER_ID = "d431ad5a-f8ce-4be2-b4dc-248b47990b39";
    private static final String PUBLIC_LIST = "/api/v1/public/explore/facilities";
    private static final AtomicReference<String> ownCacheControl = new AtomicReference<>();
    private static final AtomicReference<Integer> status = new AtomicReference<>();
    private static final HttpServer DOWNSTREAM = downstream();

    @Autowired private WebTestClient client;
    @MockitoBean private JwtTokenValidator tokenValidator;
    @MockitoBean private SessionEpochClient sessionEpochClient;
    @MockitoBean private UserStatusClient userStatusClient;
    @MockitoBean private RedisRateLimiter redisRateLimiter;

    @DynamicPropertySource
    static void routes(DynamicPropertyRegistry registry) {
        String base = "http://127.0.0.1:" + DOWNSTREAM.getAddress().getPort();
        registry.add("PARKIO_USER_SERVICE_URI", () -> base);
        registry.add("PARKIO_PARKING_SERVICE_URI", () -> base);
    }

    @BeforeEach
    void aSignedInUserAndAnAnswerWithoutACacheRule() {
        when(tokenValidator.validate(anyString())).thenReturn(Mono.error(new IllegalArgumentException("not a token")));
        when(tokenValidator.validate(TOKEN)).thenReturn(Mono.just(new AuthenticatedUser(
                USER_ID, "driver@parkio.test", List.of("USER"), "ACTIVE", 0L)));
        when(sessionEpochClient.fetchCurrentEpoch(USER_ID)).thenReturn(Mono.just(0L));
        when(userStatusClient.fetchStatus(USER_ID)).thenReturn(Mono.just(UserStatusLookup.found("ACTIVE")));
        when(redisRateLimiter.isAllowed(anyString(), anyString()))
                .thenReturn(Mono.just(new RateLimiter.Response(true, Map.of())));
        ownCacheControl.set(null);
        status.set(200);
    }

    @AfterAll
    static void stopDownstream() {
        DOWNSTREAM.stop(0);
    }

    @Test
    void anAnswerToASignedInRequestIsKeptByNoCache() {
        signedIn("/api/v1/users/me", TOKEN).expectStatus().isOk()
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, POLICY);
    }

    @ParameterizedTest
    @ValueSource(strings = {"private, max-age=30", "public, max-age=60", "no-store"})
    void anAnswerWithItsOwnRuleKeepsIt(String own) {
        ownCacheControl.set(own);

        signedIn(PUBLIC_LIST, TOKEN).expectStatus().isOk()
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, own);
    }

    @Test
    void anAnswerToARequestWithoutATokenStaysAsItIs() {
        client.get().uri(PUBLIC_LIST).exchange().expectStatus().isOk()
                .expectHeader().doesNotExist(HttpHeaders.CACHE_CONTROL);
        client.get().uri(PUBLIC_LIST).header(HttpHeaders.AUTHORIZATION, "Basic c3ludGhldGlj").exchange()
                .expectStatus().isOk().expectHeader().doesNotExist(HttpHeaders.CACHE_CONTROL);
    }

    /** Refused by the token check, by the role check, by the waitlist's own filter; served by no route. */
    @ParameterizedTest
    @CsvSource({
            "/api/v1/users/me, some-other-token, 401",
            "/api/v1/admin/users, " + TOKEN + ", 403",
            "/api/v1/waitlist/admin, " + TOKEN + ", 403",
            "/nothing/here, " + TOKEN + ", 404"})
    void anErrorOfTheGatewayItselfHasTheRuleToo(String path, String token, int expected) {
        signedIn(path, token).expectStatus().isEqualTo(expected)
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, POLICY);
    }

    @ParameterizedTest
    @ValueSource(ints = {401, 403, 404, 500})
    void anErrorOfAServiceHasTheRuleToo(int downstreamStatus) {
        status.set(downstreamStatus);

        signedIn("/api/v1/users/me", TOKEN).expectStatus().isEqualTo(downstreamStatus)
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, POLICY);
    }

    /** The body limit answers before any route; the rule must already be there. */
    @Test
    void aRefusedBodyHasTheRuleToo() {
        client.patch().uri("/api/v1/users/me").header(HttpHeaders.AUTHORIZATION, "Bearer " + TOKEN)
                .contentType(MediaType.APPLICATION_JSON).bodyValue("x".repeat(4096))
                .exchange().expectStatus().isEqualTo(413)
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, POLICY);
    }

    private WebTestClient.ResponseSpec signedIn(String path, String token) {
        return client.get().uri(path).header(HttpHeaders.AUTHORIZATION, "Bearer " + token).exchange();
    }

    private static HttpServer downstream() {
        try {
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
            server.createContext("/", SignedInResponseCachePolicyIntegrationTest::answer);
            server.start();
            return server;
        } catch (IOException ex) {
            throw new UncheckedIOException(ex);
        }
    }

    private static void answer(HttpExchange exchange) throws IOException {
        byte[] body = "{}".getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set(HttpHeaders.CONTENT_TYPE, MediaType.APPLICATION_JSON_VALUE);
        if (ownCacheControl.get() != null) {
            exchange.getResponseHeaders().set(HttpHeaders.CACHE_CONTROL, ownCacheControl.get());
        }
        exchange.sendResponseHeaders(status.get(), body.length);
        exchange.getResponseBody().write(body);
        exchange.close();
    }
}
