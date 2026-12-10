package com.parkio.gateway.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.client.UserStatusCache;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.client.UserStatusProperties;
import com.parkio.gateway.infrastructure.client.UserStatusUnavailableException;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * The appeal path and the status cache: only a cached SUSPENDED is trusted, any other cached
 * status is asked again, so a person suspended while signed in reaches the appeal at once.
 */
class AppealSessionStatusCacheTest {

    private static final String USER_ID = "66666666-6666-6666-6666-666666666666";

    private final MutableClock clock = new MutableClock(Instant.parse("2026-12-10T00:00:00Z"));
    private final UserStatusClient statusClient = mock(UserStatusClient.class);
    private final UserStatusCache cache = new UserStatusCache(clock, new UserStatusProperties());
    private final AccountStatusVerifier verifier = new AccountStatusVerifier(statusClient, cache,
            new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(), clock));

    @Test
    void suspendedWhileSignedInReachesTheAppealAtOnce() {
        cache.put(USER_ID, "ACTIVE");
        when(statusClient.fetchStatus(USER_ID)).thenReturn(Mono.just(UserStatusLookup.found("SUSPENDED")));

        MockServerWebExchange exchange = exchange();
        AtomicBoolean forwarded = appeal(exchange);

        assertThat(forwarded).isTrue();
        assertThat(cache.get(USER_ID)).contains("SUSPENDED");
        // The fresh answer replaced the entry: the next appeal call needs no lookup.
        assertThat(appeal(exchange())).isTrue();
        verify(statusClient, times(1)).fetchStatus(USER_ID);
    }

    /**
     * Restored while SUSPENDED is cached: the two appeal routes stay reachable until the entry
     * expires (at most the cache TTL, the same lag as any status change), then the appeal session
     * is revoked like any restored account's (C1: 401 TOKEN_REVOKED, the client signs in again).
     */
    @Test
    void restoredAccountLosesTheAppealSessionWhenTheCachedSuspensionExpires() {
        cache.put(USER_ID, "SUSPENDED");
        when(statusClient.fetchStatus(USER_ID)).thenReturn(Mono.just(UserStatusLookup.found("ACTIVE")));

        assertThat(appeal(exchange())).isTrue();
        verify(statusClient, never()).fetchStatus(USER_ID);

        clock.advance(new UserStatusProperties().getCacheTtl().plusSeconds(1));
        MockServerWebExchange afterExpiry = exchange();

        assertThat(appeal(afterExpiry)).isFalse();
        assertThat(afterExpiry.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
        assertThat(afterExpiry.getResponse().getBodyAsString().block()).contains("TOKEN_REVOKED");
    }

    @Test
    void aFailedLookupBehindAStaleActiveStaysClosed() {
        cache.put(USER_ID, "ACTIVE");
        when(statusClient.fetchStatus(USER_ID))
                .thenReturn(Mono.error(new UserStatusUnavailableException("user-service down")));
        MockServerWebExchange exchange = exchange();

        assertThat(appeal(exchange)).isFalse();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
    }

    private AtomicBoolean appeal(MockServerWebExchange exchange) {
        AtomicBoolean forwarded = new AtomicBoolean();
        verifier.verifyAppealSession(exchange, USER_ID, () -> Mono.fromRunnable(() -> forwarded.set(true))).block();
        return forwarded;
    }

    private static MockServerWebExchange exchange() {
        return MockServerWebExchange.from(MockServerHttpRequest.get("/api/v1/moderation/cases/me").build());
    }

    private static final class MutableClock extends Clock {
        private Instant now;

        MutableClock(Instant now) {
            this.now = now;
        }

        void advance(Duration by) {
            now = now.plus(by);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return now;
        }
    }
}
