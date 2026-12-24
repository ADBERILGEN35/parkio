package com.parkio.parking.infrastructure.geocoding;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.parkio.parking.application.geocoding.CarParkNames;
import com.parkio.parking.application.geocoding.GeocodeCaller;
import com.parkio.parking.application.geocoding.GeocodeResult;
import com.parkio.parking.application.geocoding.GeocodeSearchOutcome;
import com.parkio.parking.application.geocoding.GeocodingService;
import com.parkio.parking.application.geocoding.GeocodingUnavailableException;
import com.parkio.parking.application.port.GeocodingCache;
import com.parkio.parking.infrastructure.config.GeocodingProperties;
import io.github.resilience4j.ratelimiter.RateLimiter;
import io.github.resilience4j.ratelimiter.RateLimiterConfig;
import io.github.resilience4j.ratelimiter.RateLimiterRegistry;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;

/** What one account gets of the provider's requests, alone and beside others. */
@Timeout(30)
class AccountSearchShareTest {

    private static final UUID ACCOUNT = new UUID(0, 1);
    private static final GeocodeCaller BUSY = GeocodeCaller.signedIn(ACCOUNT);
    private static final GeocodeCaller OTHER = GeocodeCaller.signedIn(new UUID(0, 2));

    private final List<Thread> started = new ArrayList<>();

    @AfterEach
    void endTheSearchesThatWait() {
        started.forEach(Thread::interrupt);
    }

    /** The provider's limit counts by the hour here, so that a slow runner changes nothing. */
    @Test
    void anAccountThatKeepsSearchingLeavesTheProviderToOthers() throws Exception {
        GeocodingService search = searchWith(limiter(4, Duration.ofHours(1), Duration.ZERO));
        for (String text : List.of("alsancak 1", "alsancak 2", "alsancak 3")) {
            assertThat(search.search(text, 5, null, BUSY).results()).hasSize(1);
        }
        CompletableFuture<GeocodeSearchOutcome> older = start(() -> search.search("alsancak 4", 5, null, BUSY));
        CompletableFuture<GeocodeSearchOutcome> newer = start(() -> search.search("alsancak 5", 5, null, BUSY));

        assertThat(search.search("konak", 5, null, OTHER).results()).hasSize(1);

        assertThat(older.get(10, TimeUnit.SECONDS)).isEqualTo(GeocodeSearchOutcome.unanswered());
        assertThat(newer).isNotDone();
    }

    /** On the provider's limit as application.yml has it. Both apps drop the older search at the next one. */
    @Test
    void theLastTextOfSomebodyWhoTypesSlowlyIsAnswered() throws Exception {
        GeocodingService search = searchWith(limiter(1, Duration.ofSeconds(1), Duration.ofSeconds(1)));
        CompletableFuture<GeocodeSearchOutcome> last = null;
        for (String text : List.of("als", "alsa", "alsan", "alsanc", "alsanca")) {
            last = start(() -> search.search(text, 5, null, BUSY));
            Thread.sleep(400);
        }

        assertThat(last.get(10, TimeUnit.SECONDS).results()).extracting(GeocodeResult::primary)
                .containsExactly("alsanca");
    }

    @Test
    void afterThreeAtOnceTheRequestsComeHalfAsOftenAsTheProviderAllows() {
        LimitedAccountSearchShare share = tenRequestsASecond();
        long start = System.nanoTime();

        for (int search = 1; search <= 8; search++) {
            assertThat(share.take(ACCOUNT, search)).isTrue();
        }

        assertThat(Duration.ofNanos(System.nanoTime() - start)).isGreaterThanOrEqualTo(Duration.ofSeconds(1));
    }

    @Test
    void onlyTheNewestSearchOfAnAccountWaits() throws Exception {
        LimitedAccountSearchShare share = usedUpForHours();
        CompletableFuture<Boolean> fourth = start(() -> share.take(ACCOUNT, 4));
        CompletableFuture<Boolean> sixth = start(() -> share.take(ACCOUNT, 6));

        assertThat(fourth.get(10, TimeUnit.SECONDS)).isFalse();
        assertThat(share.take(ACCOUNT, 5)).isFalse();
        assertThat(sixth).isNotDone();
    }

    @Test
    void aSearchThatIsInterruptedWhileItWaitsGivesUp() {
        LimitedAccountSearchShare share = usedUpForHours();
        Thread.currentThread().interrupt();

        assertThat(share.take(ACCOUNT, 4)).isFalse();

        assertThat(Thread.interrupted()).isTrue();
    }

    @Test
    void anAccountIsForgottenOnceItsShareIsWholeAgain() throws Exception {
        LimitedAccountSearchShare share = tenRequestsASecond();
        share.take(ACCOUNT, 1);
        Thread.sleep(250);

        share.take(OTHER.account(), 2);

        assertThat(share.accountsInMemory()).isEqualTo(1);
    }

    private static LimitedAccountSearchShare tenRequestsASecond() {
        return new LimitedAccountSearchShare(
                RateLimiterRegistry.of(limiter(36_000, Duration.ofHours(1), Duration.ZERO)));
    }

    private static LimitedAccountSearchShare usedUpForHours() {
        LimitedAccountSearchShare share =
                new LimitedAccountSearchShare(RateLimiterRegistry.of(limiter(1, Duration.ofHours(1), Duration.ZERO)));
        for (int search = 1; search <= 3; search++) {
            assertThat(share.take(ACCOUNT, search)).isTrue();
        }
        return share;
    }

    private static RateLimiterConfig limiter(int requests, Duration period, Duration longestWait) {
        return RateLimiterConfig.custom().limitForPeriod(requests).limitRefreshPeriod(period)
                .timeoutDuration(longestWait).build();
    }

    /** The whole search, with a provider that answers whatever its limit lets through and a cache without an entry. */
    private static GeocodingService searchWith(RateLimiterConfig limit) {
        RateLimiterRegistry limiters = RateLimiterRegistry.of(limit);
        RateLimiter everybody = limiters.rateLimiter(NominatimGeocodingProvider.RESILIENCE_INSTANCE);
        CarParkNames noCarParkIsCalledLikeThat = mock(CarParkNames.class);
        when(noCarParkIsCalledLikeThat.find(any(), any(), any())).thenReturn(new CarParkNames.Found(List.of(), false));
        return new GeocodingService((query, results, near) -> {
            if (!everybody.acquirePermission()) {
                throw new GeocodingUnavailableException("the provider's limit is reached", null);
            }
            return List.of(new GeocodeResult("1", query, query, "", 38.43, 27.14));
        }, mock(GeocodingCache.class), new LimitedAccountSearchShare(limiters),
                new LimitedAnonymousSearchShare(limiters), noCarParkIsCalledLikeThat, new GeocodingProperties());
    }

    /** Comes back when the search waits or has ended, so that the next one is the newer one. */
    private <T> CompletableFuture<T> start(Supplier<T> search) throws InterruptedException {
        CompletableFuture<T> answer = new CompletableFuture<>();
        Thread thread = new Thread(() -> answer.complete(search.get()));
        started.add(thread);
        thread.start();
        while (thread.getState() != Thread.State.TIMED_WAITING && thread.isAlive()) {
            Thread.sleep(5);
        }
        return answer;
    }
}
