package com.parkio.gateway.infrastructure.security;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.spy;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.client.SessionEpochCache;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.SessionEpochProperties;
import com.parkio.gateway.infrastructure.client.SessionEpochUnavailableException;
import com.parkio.gateway.infrastructure.client.UserStatusCache;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.client.UserStatusProperties;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import reactor.core.Disposable;
import reactor.core.publisher.Mono;
import reactor.core.publisher.Sinks;

/**
 * Requests of one user that miss the cache at the same moment (an app start sends several calls
 * at once) share one session-epoch lookup and one status lookup instead of one each.
 */
class ParallelLookupSharingTest {

    private static final String USER_ID = "55555555-5555-5555-5555-555555555555";
    private static final int PARALLEL = 8;
    private static final Clock CLOCK = Clock.fixed(Instant.parse("2026-12-10T00:00:00Z"), ZoneOffset.UTC);
    private static final GatewayErrorResponseWriter ERRORS =
            new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(), CLOCK);

    private final SessionEpochClient epochClient = mock(SessionEpochClient.class);
    private final SessionEpochCache epochCache = new SessionEpochCache(CLOCK, new SessionEpochProperties());
    private final SessionEpochVerifier epochVerifier = new SessionEpochVerifier(epochClient, epochCache, ERRORS);
    private final UserStatusClient statusClient = mock(UserStatusClient.class);
    private final AccountStatusVerifier statusVerifier = new AccountStatusVerifier(
            statusClient, new UserStatusCache(CLOCK, new UserStatusProperties()), ERRORS);

    @Test
    void parallelEpochChecksOfOneUserShareOneLookup() {
        Sinks.One<Long> answer = Sinks.one();
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(answer.asMono());
        AtomicInteger passed = new AtomicInteger();

        for (int i = 0; i < PARALLEL; i++) {
            epochVerifier.verify(exchange(), USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet))
                    .subscribe();
        }
        answer.tryEmitValue(4L);

        assertThat(passed.get()).isEqualTo(PARALLEL);
        verify(epochClient, times(1)).fetchCurrentEpoch(USER_ID);
    }

    /** A request that starts after an eviction must not take an answer read before the change. */
    @Test
    void aRequestAfterAnEvictionDoesNotJoinTheEarlierLookup() {
        Sinks.One<Long> before = Sinks.one();
        Sinks.One<Long> after = Sinks.one();
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(before.asMono(), after.asMono());
        MockServerWebExchange late = exchange();
        AtomicInteger passed = new AtomicInteger();

        epochVerifier.verify(exchange(), USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        epochCache.evict(USER_ID);
        epochVerifier.verify(late, USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        before.tryEmitValue(4L);
        after.tryEmitValue(5L);

        verify(epochClient, times(2)).fetchCurrentEpoch(USER_ID);
        assertThat(passed.get()).isEqualTo(1);
        assertThat(late.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    @Test
    void aFailedLookupIsNotSharedWithLaterRequests() {
        when(epochClient.fetchCurrentEpoch(USER_ID))
                .thenReturn(Mono.error(new SessionEpochUnavailableException("auth-service down")), Mono.just(4L));
        MockServerWebExchange first = exchange();
        AtomicInteger passed = new AtomicInteger();

        epochVerifier.verify(first, USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).block();
        epochVerifier.verify(exchange(), USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).block();

        assertThat(first.getResponse().getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(passed.get()).isEqualTo(1);
        verify(epochClient, times(2)).fetchCurrentEpoch(USER_ID);
    }

    /**
     * Evicted between reading the generation and joining: the request must not take the earlier
     * lookup's answer, which may predate the change.
     */
    @Test
    void anEvictionJustBeforeTheJoinMakesTheRequestAskAgain() {
        SessionEpochCache racingCache = spy(new SessionEpochCache(CLOCK, new SessionEpochProperties()));
        SessionEpochVerifier verifier = new SessionEpochVerifier(epochClient, racingCache, ERRORS);
        Sinks.One<Long> before = Sinks.one();
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(before.asMono(), Mono.just(5L));
        AtomicInteger passed = new AtomicInteger();
        verifier.verify(exchange(), USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        AtomicBoolean evictNow = new AtomicBoolean(true);
        doAnswer(call -> {
            long generation = (long) call.callRealMethod();
            if (evictNow.getAndSet(false)) {
                racingCache.evict(USER_ID);
            }
            return generation;
        }).when(racingCache).generation(USER_ID);
        MockServerWebExchange late = exchange();

        verifier.verify(late, USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        before.tryEmitValue(4L);

        verify(epochClient, times(2)).fetchCurrentEpoch(USER_ID);
        assertThat(passed.get()).isEqualTo(1);
        assertThat(late.getResponse().getStatusCode()).isEqualTo(HttpStatus.UNAUTHORIZED);
    }

    /** A waiter that gives up does not take the answer away from the others, nor from later requests. */
    @Test
    void aCancelledWaiterLeavesTheSharedLookupToTheOthers() {
        Sinks.One<Long> answer = Sinks.one();
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(answer.asMono(), Mono.just(4L));
        AtomicInteger passed = new AtomicInteger();

        Disposable cancelled = epochVerifier.verify(exchange(), USER_ID, 4L,
                () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        MockServerWebExchange waiting = exchange();
        epochVerifier.verify(waiting, USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        cancelled.dispose();
        answer.tryEmitValue(4L);

        assertThat(passed.get()).isEqualTo(1);
        assertThat(waiting.getResponse().getStatusCode()).isNull();
    }

    /** All waiters gave up: the next request still gets an answer, shared or its own. */
    @Test
    void aLookupEveryWaiterCancelledDoesNotStrandTheNextRequest() {
        Sinks.One<Long> abandoned = Sinks.one();
        when(epochClient.fetchCurrentEpoch(USER_ID)).thenReturn(abandoned.asMono(), Mono.just(4L));
        AtomicInteger passed = new AtomicInteger();

        epochVerifier.verify(exchange(), USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet))
                .subscribe().dispose();
        epochVerifier.verify(exchange(), USER_ID, 4L, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        abandoned.tryEmitValue(4L);

        assertThat(passed.get()).isEqualTo(1);
    }

    @Test
    void parallelStatusChecksOfOneUserShareOneLookup() {
        Sinks.One<UserStatusLookup> answer = Sinks.one();
        when(statusClient.fetchStatus(USER_ID)).thenReturn(answer.asMono());
        AtomicInteger passed = new AtomicInteger();

        for (int i = 0; i < PARALLEL; i++) {
            statusVerifier.verify(exchange(), USER_ID, () -> Mono.fromRunnable(passed::incrementAndGet)).subscribe();
        }
        answer.tryEmitValue(UserStatusLookup.found("ACTIVE"));

        assertThat(passed.get()).isEqualTo(PARALLEL);
        verify(statusClient, times(1)).fetchStatus(USER_ID);
    }

    private static MockServerWebExchange exchange() {
        return MockServerWebExchange.from(MockServerHttpRequest.get("/api/v1/users/me").build());
    }
}
