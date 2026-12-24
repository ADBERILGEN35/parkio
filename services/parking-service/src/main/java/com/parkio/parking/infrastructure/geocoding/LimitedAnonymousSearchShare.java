package com.parkio.parking.infrastructure.geocoding;

import com.parkio.parking.application.port.AnonymousSearchShare;
import io.github.resilience4j.ratelimiter.RateLimiter;
import io.github.resilience4j.ratelimiter.RateLimiterRegistry;
import org.springframework.stereotype.Component;

/**
 * The share as a second limiter in front of the provider's own. The provider's limiter lets a caller queue for
 * its next second. A search without an account must not do that, or it would take the second for which somebody
 * with an account is about to wait, so it goes on only while a request is free now.
 */
@Component
public class LimitedAnonymousSearchShare implements AnonymousSearchShare {

    static final String RESILIENCE_INSTANCE = "geocoding-anonymous";

    private final RateLimiter share;
    private final RateLimiter everybody;

    public LimitedAnonymousSearchShare(RateLimiterRegistry limiters) {
        this.share = limiters.rateLimiter(RESILIENCE_INSTANCE);
        this.everybody = limiters.rateLimiter(NominatimGeocodingProvider.RESILIENCE_INSTANCE);
    }

    @Override
    public boolean take() {
        return share.acquirePermission() && everybody.getMetrics().getAvailablePermissions() > 0;
    }
}
