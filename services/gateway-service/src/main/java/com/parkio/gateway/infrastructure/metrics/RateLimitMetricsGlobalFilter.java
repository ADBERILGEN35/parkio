package com.parkio.gateway.infrastructure.metrics;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Counts {@code parkio.gateway.rate.limit.rejected.count}: routed requests answered with
 * {@code 429 Too Many Requests}. That is mostly the edge {@code RequestRateLimiter} rejecting a
 * caller, but a 429 a service answers itself is counted too (media-service's upload quota,
 * auth-service's sign-in throttle), so a spike means abuse, an undersized edge limit, or callers
 * hitting a service's own limit. The gateway's local waitlist controller does not run through
 * this chain, so its 429 is not counted here.
 *
 * <p>Runs at order +2 (after path canonicalization, before everything else) so the counter
 * still fires when the route's rate limiter short-circuits the chain.
 */
@Component
public class RateLimitMetricsGlobalFilter implements GlobalFilter, Ordered {

    private final Counter rejected;

    public RateLimitMetricsGlobalFilter(MeterRegistry registry) {
        this.rejected = Counter.builder("parkio.gateway.rate.limit.rejected.count")
                .description("Requests rejected at the edge with 429 Too Many Requests")
                .register(registry);
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        return chain.filter(exchange).doFinally(signal -> {
            if (HttpStatus.TOO_MANY_REQUESTS.equals(exchange.getResponse().getStatusCode())) {
                rejected.increment();
            }
        });
    }

    @Override
    public int getOrder() {
        // After CorrelationId (+0) and path canonicalization (+1), before gateway-auth header (+5).
        return Ordered.HIGHEST_PRECEDENCE + 2;
    }
}
