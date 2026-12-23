package com.parkio.gateway.infrastructure.web;

import static org.hamcrest.Matchers.containsString;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.security.AuthenticatedUser;
import com.parkio.gateway.infrastructure.security.JwtTokenValidator;
import com.parkio.gateway.shared.GatewayHeaders;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webtestclient.autoconfigure.AutoConfigureWebTestClient;
import org.springframework.cloud.gateway.filter.ratelimit.RateLimiter;
import org.springframework.cloud.gateway.filter.ratelimit.RedisRateLimiter;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.reactive.server.WebTestClient;
import reactor.core.publisher.Mono;

/**
 * #733: the edge {@code RequestRateLimiter}, on every route, used to deny with an empty 429, so the
 * apps could read no code and the trace id was only in the {@code X-Correlation-Id} header. A denied
 * request now gets the standard ApiError, RATE_LIMITED with its traceId, and keeps the limiter's,
 * the correlation and the CORS headers. The real route table and filter chain run; only the Redis
 * rate limiter and the identity lookups are stubbed.
 */
@SpringBootTest(properties = "parkio.gateway.public-surface.public-explore-enabled=true")
@AutoConfigureWebTestClient
@ActiveProfiles("test")
class RateLimitedResponseIntegrationTest {

    private static final String ACCESS_TOKEN = "rate-limited-route-token";
    private static final String USER_ID = "aaaaaaaa-0000-0000-0000-000000000733";
    private static final String ALLOWED_ORIGIN = "http://localhost:3000";
    // CORS needs an absolute request URI to tell the request's own origin from the caller's.
    private static final String GATEWAY_BASE = "http://gateway.parkio.test";

    @Autowired
    private WebTestClient webTestClient;

    @MockitoBean
    private JwtTokenValidator tokenValidator;

    @MockitoBean
    private SessionEpochClient sessionEpochClient;

    @MockitoBean
    private UserStatusClient userStatusClient;

    @MockitoBean
    private RedisRateLimiter redisRateLimiter;

    @BeforeEach
    void denyEveryRequest() {
        when(tokenValidator.validate(ACCESS_TOKEN)).thenReturn(Mono.just(new AuthenticatedUser(
                USER_ID, "driver@parkio.test", List.of("USER"), "ACTIVE", 0L)));
        when(sessionEpochClient.fetchCurrentEpoch(USER_ID)).thenReturn(Mono.just(0L));
        when(userStatusClient.fetchStatus(USER_ID)).thenReturn(Mono.just(UserStatusLookup.found("ACTIVE")));
        when(redisRateLimiter.isAllowed(anyString(), anyString())).thenReturn(Mono.just(new RateLimiter.Response(
                false, Map.of(
                        "X-RateLimit-Remaining", "0",
                        "X-RateLimit-Burst-Capacity", "5",
                        "X-RateLimit-Replenish-Rate", "2",
                        "X-RateLimit-Requested-Tokens", "5"))));
    }

    @Test
    void aDeniedAnonymousRequestGetsTheApiErrorAndKeepsItsHeaders() {
        webTestClient.get().uri(GATEWAY_BASE + "/api/v1/public/explore/facilities")
                .header(HttpHeaders.ORIGIN, ALLOWED_ORIGIN)
                .header(GatewayHeaders.CORRELATION_ID, "corr-rate-limited")
                .exchange()
                .expectStatus().isEqualTo(429)
                .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-rate-limited")
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_ORIGIN, ALLOWED_ORIGIN)
                .expectHeader().valueEquals(HttpHeaders.ACCESS_CONTROL_ALLOW_CREDENTIALS, "true")
                .expectHeader().valueEquals("X-RateLimit-Remaining", "0")
                .expectHeader().valueEquals("X-RateLimit-Burst-Capacity", "5")
                // Five tokens at two per second: the bucket holds this request again in three seconds.
                .expectHeader().valueEquals(HttpHeaders.RETRY_AFTER, "3")
                .expectHeader().value(HttpHeaders.ACCESS_CONTROL_EXPOSE_HEADERS, containsString(HttpHeaders.RETRY_AFTER))
                .expectHeader().contentTypeCompatibleWith(MediaType.APPLICATION_JSON)
                .expectBody()
                .jsonPath("$.code").isEqualTo("RATE_LIMITED")
                .jsonPath("$.message").isEqualTo("Too many requests. Try again later.")
                .jsonPath("$.traceId").isEqualTo("corr-rate-limited")
                .jsonPath("$.timestamp").isNotEmpty();
    }

    @Test
    void aDeniedAuthenticatedRequestGetsTheSameApiErrorAndTheRuleOfSignedInRequests() {
        webTestClient.get().uri("/api/v1/users/me")
                .header(HttpHeaders.AUTHORIZATION, "Bearer " + ACCESS_TOKEN)
                .header(GatewayHeaders.CORRELATION_ID, "corr-rate-limited-user")
                .exchange()
                .expectStatus().isEqualTo(429)
                .expectHeader().valueEquals(GatewayHeaders.CORRELATION_ID, "corr-rate-limited-user")
                .expectHeader().valueEquals("X-RateLimit-Remaining", "0")
                .expectHeader().valueEquals(HttpHeaders.RETRY_AFTER, "3")
                .expectHeader().valueEquals(HttpHeaders.CACHE_CONTROL, "private, no-store")
                .expectBody()
                .jsonPath("$.code").isEqualTo("RATE_LIMITED")
                .jsonPath("$.traceId").isEqualTo("corr-rate-limited-user");
    }
}
