package com.parkio.gateway.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.client.SessionEpochCache;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.SessionEpochProperties;
import com.parkio.gateway.infrastructure.config.GatewayPublicSurfaceProperties;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Locale;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;
import reactor.core.publisher.Sinks;

/**
 * After a relayed call that raised a user's session epoch succeeds, the user's other sessions
 * stop at their next request instead of working on until the cached epoch expires. The clock
 * stands still in every test: the cache keeps its production TTL (30 s) throughout.
 */
class SessionEpochChangeGlobalFilterTest {

    private static final String USER_ID = "11111111-1111-1111-1111-111111111111";
    private static final String TARGET_ID = "22222222-2222-2222-2222-222222222222";
    private static final String ADMIN_ID = "33333333-3333-3333-3333-333333333333";
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-06-09T00:00:00Z"), ZoneOffset.UTC);

    private final Map<String, Long> currentEpoch = new ConcurrentHashMap<>();
    /** When set, the next lookup answers only when the test emits into it. */
    private final AtomicReference<Sinks.One<Long>> heldLookup = new AtomicReference<>();
    private final SessionEpochClient client = mock(SessionEpochClient.class);
    private final SessionEpochCache cache = new SessionEpochCache(CLOCK, new SessionEpochProperties());
    private final SessionEpochGlobalFilter epochCheck = new SessionEpochGlobalFilter(
            new PublicEndpoints(new GatewayPublicSurfaceProperties()),
            new SessionEpochVerifier(client, cache,
                    new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(), CLOCK)));
    private final SessionEpochChangeGlobalFilter changes = new SessionEpochChangeGlobalFilter(cache);

    @BeforeEach
    void setUp() {
        currentEpoch.put(USER_ID, 3L);
        currentEpoch.put(TARGET_ID, 3L);
        currentEpoch.put(ADMIN_ID, 0L);
        when(client.fetchCurrentEpoch(anyString()))
                .thenAnswer(invocation -> {
                    Sinks.One<Long> held = heldLookup.getAndSet(null);
                    return held != null ? held.asMono() : Mono.just(currentEpoch.get(invocation.getArgument(0)));
                });
    }

    @ParameterizedTest
    @CsvSource({"POST, /api/v1/auth/logout-all", "POST, /api/v1/auth/change-password", "DELETE, /api/v1/account"})
    void otherSessionsOfTheCallerStopRightAfterTheirEpochChanged(HttpMethod method, String path) {
        assertThat(request(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK)).isEqualTo(HttpStatus.OK);

        assertThat(request(USER_ID, 3L, method, path, HttpStatus.NO_CONTENT)).isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(request(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK))
                .isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(request(USER_ID, 4L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK)).isEqualTo(HttpStatus.OK);
    }

    @ParameterizedTest
    @ValueSource(strings = {"suspend", "revoke-sessions", "roles"})
    void sessionsOfTheTargetStopRightAfterAnAdminChangedItsEpoch(String action) {
        assertThat(request(TARGET_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK)).isEqualTo(HttpStatus.OK);

        // Upper case on purpose: auth-service accepts it, the cache is keyed by the token subject.
        String path = "/api/v1/admin/users/" + TARGET_ID.toUpperCase(Locale.ROOT) + "/" + action;
        assertThat(request(ADMIN_ID, 0L, HttpMethod.POST, path, HttpStatus.OK)).isEqualTo(HttpStatus.OK);

        assertThat(request(TARGET_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK))
                .isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    /** Ending one session raises the epoch too, so the ended device stops at once and not after the cache TTL. */
    @Test
    void sessionsOfTheTargetStopRightAfterAnAdminEndedOneOfThem() {
        assertThat(request(TARGET_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK)).isEqualTo(HttpStatus.OK);

        String path = "/api/v1/admin/users/" + TARGET_ID + "/sessions/44444444-4444-4444-4444-444444444444";
        assertThat(request(ADMIN_ID, 0L, HttpMethod.DELETE, path, HttpStatus.NO_CONTENT))
                .isEqualTo(HttpStatus.NO_CONTENT);

        assertThat(request(TARGET_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK))
                .isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(request(TARGET_ID, 4L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK)).isEqualTo(HttpStatus.OK);
    }

    /**
     * A lookup that read the epoch before the change and answers after the eviction may not
     * store it: the old token would be accepted again for one more TTL. (The change comes from
     * an admin: a request of the same user made while the lookup runs would share that lookup
     * and wait for it.)
     */
    @Test
    void lookupThatAnswersAfterTheEvictionDoesNotBringTheOldEpochBack() {
        Sinks.One<Long> slowLookup = Sinks.one();
        heldLookup.set(slowLookup);
        ServerWebExchange inFlight = exchange(TARGET_ID, 3L, HttpMethod.GET, "/api/v1/users/me");
        epochCheck.filter(inFlight, checked -> changes.filter(checked, answer(HttpStatus.OK))).subscribe();

        String path = "/api/v1/admin/users/" + TARGET_ID + "/revoke-sessions";
        assertThat(request(ADMIN_ID, 0L, HttpMethod.POST, path, HttpStatus.OK)).isEqualTo(HttpStatus.OK);
        slowLookup.tryEmitValue(3L);

        assertThat(request(TARGET_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK))
                .isEqualTo(HttpStatus.UNAUTHORIZED);
        verify(client, times(2)).fetchCurrentEpoch(TARGET_ID);
    }

    /** A request of the same user made while its lookup runs waits for that lookup's answer. */
    @Test
    void aRequestMadeWhileTheLookupRunsSharesIt() {
        Sinks.One<Long> slowLookup = Sinks.one();
        heldLookup.set(slowLookup);
        ServerWebExchange first = exchange(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me");
        ServerWebExchange second = exchange(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me");
        Mono<Void> firstDone = epochCheck.filter(first, checked -> changes.filter(checked, answer(HttpStatus.OK)))
                .cache();
        Mono<Void> secondDone = epochCheck.filter(second, checked -> changes.filter(checked, answer(HttpStatus.OK)))
                .cache();
        firstDone.subscribe();
        secondDone.subscribe();

        slowLookup.tryEmitValue(3L);
        firstDone.block();
        secondDone.block();

        assertThat(first.getResponse().getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(second.getResponse().getStatusCode()).isEqualTo(HttpStatus.OK);
        verify(client, times(1)).fetchCurrentEpoch(USER_ID);
    }

    /** A refused change raised nothing: the cached epoch keeps deciding, without a lookup. */
    @ParameterizedTest
    @ValueSource(ints = {400, 401, 403, 429, 503})
    void aCallThatDidNotSucceedKeepsTheCachedEpoch(int status) {
        request(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK);

        request(USER_ID, 3L, HttpMethod.POST, "/api/v1/auth/change-password", HttpStatus.valueOf(status));

        assertThat(request(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK)).isEqualTo(HttpStatus.OK);
        // One lookup for the first request; the change-password call and the last one used the cache.
        verify(client, times(1)).fetchCurrentEpoch(USER_ID);
    }

    @ParameterizedTest
    @CsvSource({"GET, /api/v1/auth/logout-all", "POST, /api/v1/auth/logout-all/extra", "POST, /api/v1/users/me",
            "POST, /api/v1/admin/users/" + TARGET_ID + "/reactivate",
            "GET, /api/v1/admin/users/" + TARGET_ID + "/sessions"})
    void otherCallsLeaveTheCacheAlone(HttpMethod method, String path) {
        request(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK);

        request(USER_ID, 3L, method, path, HttpStatus.OK);

        request(USER_ID, 3L, HttpMethod.GET, "/api/v1/users/me", HttpStatus.OK);
        verify(client, times(1)).fetchCurrentEpoch(USER_ID);
    }

    /**
     * Sends one authenticated request through the epoch check and this filter; a request that
     * passes is answered by a downstream stand-in with {@code downstreamStatus}. The epoch the
     * downstream call raised is visible to lookups once it has answered, as in auth-service.
     */
    private HttpStatus request(String userId, long tokenEpoch, HttpMethod method, String path,
                               HttpStatus downstreamStatus) {
        ServerWebExchange exchange = exchange(userId, tokenEpoch, method, path);
        GatewayFilterChain downstream = routed -> {
            if (downstreamStatus.is2xxSuccessful() && raisesEpoch(method, path)) {
                String affected = path.startsWith("/api/v1/admin/") ? TARGET_ID : userId;
                currentEpoch.merge(affected, 1L, Long::sum);
            }
            routed.getResponse().setStatusCode(downstreamStatus);
            return routed.getResponse().setComplete();
        };
        GatewayFilterChain afterEpochCheck = checked -> changes.filter(checked, downstream);

        epochCheck.filter(exchange, afterEpochCheck).block();

        return HttpStatus.valueOf(exchange.getResponse().getStatusCode().value());
    }

    private static ServerWebExchange exchange(String userId, long tokenEpoch, HttpMethod method, String path) {
        ServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest
                .method(method, "http://localhost:8080" + path)
                .header(GatewayHeaders.USER_ID, userId)
                .build());
        exchange.getAttributes().put(GatewayHeaders.TOKEN_SESSION_EPOCH_ATTRIBUTE, tokenEpoch);
        return exchange;
    }

    private static GatewayFilterChain answer(HttpStatus status) {
        return routed -> {
            routed.getResponse().setStatusCode(status);
            return routed.getResponse().setComplete();
        };
    }

    private static boolean raisesEpoch(HttpMethod method, String path) {
        return (method == HttpMethod.POST && (path.endsWith("/logout-all") || path.endsWith("/change-password")
                || path.endsWith("/suspend") || path.endsWith("/revoke-sessions") || path.endsWith("/roles")))
                || (method == HttpMethod.DELETE && (path.equals("/api/v1/account") || path.contains("/sessions/")));
    }
}
