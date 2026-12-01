package com.parkio.gateway.infrastructure.web;

import java.util.regex.Pattern;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpHeaders;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Applies the frozen cache contract to location-sensitive parking routes: every response, errors
 * included, carries {@code Cache-Control: no-store}. Their rate-limit 429 is the standard ApiError,
 * as on every route (RateLimitedResponseGlobalFilter, #733).
 */
@Component
public class ParkingSessionResponsePolicyGlobalFilter implements GlobalFilter, Ordered {

    private static final String SESSION_PATH_PREFIX = "/api/v1/parking/sessions";
    private static final Pattern COMMUNITY_CLAIM_PATH =
            Pattern.compile("^/api/v1/parking/spots/[^/]+/claim$");

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        if (isSensitiveParkingPath(exchange)) {
            exchange.getResponse().getHeaders().set(HttpHeaders.CACHE_CONTROL, "no-store");
        }
        return chain.filter(exchange);
    }

    @Override
    public int getOrder() {
        // After correlation/path/metrics filters, before authentication and route filters.
        return Ordered.HIGHEST_PRECEDENCE + 3;
    }

    private static boolean isSensitiveParkingPath(ServerWebExchange exchange) {
        String path = exchange.getRequest().getPath().pathWithinApplication().value();
        return path.equals(SESSION_PATH_PREFIX)
                || path.startsWith(SESSION_PATH_PREFIX + "/")
                || COMMUNITY_CLAIM_PATH.matcher(path).matches();
    }
}
