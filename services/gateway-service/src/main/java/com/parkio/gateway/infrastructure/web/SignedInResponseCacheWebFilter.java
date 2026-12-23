package com.parkio.gateway.infrastructure.web;

import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

/**
 * Keeps answers to signed-in requests out of every cache (X-18). They hold personal data (home position, saved
 * places, profile, notifications), so an answer to a request with a bearer token gets
 * {@code Cache-Control: private, no-store}, an error too. An answer with a {@code Cache-Control} of its own keeps
 * it, and requests without a token are left alone.
 *
 * <p>The header is set when the answer is about to be sent: only then is it known whether the service, a route
 * filter or a controller of the gateway has set one. A WebFilter, because the waitlist's controllers and the errors
 * written before routing never reach the gateway filter chain. It has the order of {@link CorrelationIdWebFilter}
 * (neither depends on the other), before every filter that can refuse a request with an error body.
 */
@Component
@Order(CorrelationIdWebFilter.ORDER)
public class SignedInResponseCacheWebFilter implements WebFilter {

    private static final String BEARER_PREFIX = "Bearer ";
    private static final String POLICY = "private, no-store";

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        String authorization = exchange.getRequest().getHeaders().getFirst(HttpHeaders.AUTHORIZATION);
        if (authorization != null && authorization.startsWith(BEARER_PREFIX)) {
            ServerHttpResponse response = exchange.getResponse();
            response.beforeCommit(() -> {
                if (response.getHeaders().getFirst(HttpHeaders.CACHE_CONTROL) == null) {
                    response.getHeaders().set(HttpHeaders.CACHE_CONTROL, POLICY);
                }
                return Mono.empty();
            });
        }
        return chain.filter(exchange);
    }
}
