package com.parkio.parking.infrastructure.geocoding;

import com.parkio.parking.application.port.AccountSearchShare;
import io.github.resilience4j.ratelimiter.RateLimiterConfig;
import io.github.resilience4j.ratelimiter.RateLimiterRegistry;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import org.springframework.stereotype.Component;

/**
 * Three requests at once, enough for a name typed with a pause or two, and then one for every two that the provider
 * allows. The other one is left to everybody else, so whoever searches beside a busy account does not find the
 * provider taken. Kept in memory, like the provider's own limiter.
 */
@Component
public class LimitedAccountSearchShare implements AccountSearchShare {

    private static final int REQUESTS_AT_ONCE = 3;

    /** Only the accounts that searched in the last seconds. */
    private final Map<UUID, Share> shares = new HashMap<>();
    private final long nanosPerRequest;

    public LimitedAccountSearchShare(RateLimiterRegistry limiters) {
        RateLimiterConfig everybody =
                limiters.rateLimiter(NominatimGeocodingProvider.RESILIENCE_INSTANCE).getRateLimiterConfig();
        this.nanosPerRequest = everybody.getLimitRefreshPeriod().multipliedBy(2)
                .dividedBy(everybody.getLimitForPeriod()).toNanos();
    }

    @Override
    public synchronized boolean take(UUID account, long search) {
        long now = System.nanoTime();
        shares.values().removeIf(share -> share.wholeAt - now <= 0);
        Share share = shares.computeIfAbsent(account, id -> new Share(now));
        if (search < share.newestSearch) {
            return false;
        }
        share.newestSearch = search;
        notifyAll(); // for the older search that waits
        try {
            for (long wait = nextRequestIn(share); wait > 0; wait = nextRequestIn(share)) {
                TimeUnit.NANOSECONDS.timedWait(this, wait);
                if (share.newestSearch != search) {
                    return false;
                }
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
            return false;
        }
        share.wholeAt += nanosPerRequest;
        return true;
    }

    private long nextRequestIn(Share share) {
        return share.wholeAt - (REQUESTS_AT_ONCE - 1) * nanosPerRequest - System.nanoTime();
    }

    synchronized int accountsInMemory() {
        return shares.size();
    }

    private static final class Share {

        private long newestSearch;
        /** When every request at once is there again, in {@link System#nanoTime}. */
        private long wholeAt;

        private Share(long now) {
            this.wholeAt = now;
        }
    }
}
