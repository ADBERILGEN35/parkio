package com.parkio.gateway.infrastructure.web;

import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.cloud.gateway.filter.ratelimit.RedisRateLimiter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.http.server.reactive.ServerHttpResponseDecorator;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Writes the edge rate limiter's denial as the standard {@link com.parkio.gateway.shared.ApiError}:
 * a 429 with the code RATE_LIMITED and the request's correlation id as {@code traceId} (#733).
 * Spring Cloud Gateway's {@code RequestRateLimiter}, which runs on every route, denies a request by
 * setting 429 and completing the response with no body. The apps could then read no code, and the id
 * was only in the {@code X-Correlation-Id} header.
 *
 * <p>The response is decorated before any route filter runs, and a 429 that is completed without a
 * body is written through {@link GatewayErrorResponseWriter}. The headers already on the response
 * stay: the limiter's {@code X-RateLimit-*}, the correlation id and the CORS headers. It adds
 * {@code Retry-After}, which both apps read to say how long to wait. The parking
 * session routes used to do this on their own (ParkingSessionResponsePolicyGlobalFilter); every
 * route does it now.
 */
@Component
public class RateLimitedResponseGlobalFilter implements GlobalFilter, Ordered {

    private static final long MIN_RETRY_AFTER_SECONDS = 1;

    private final GatewayErrorResponseWriter errorWriter;

    public RateLimitedResponseGlobalFilter(GatewayErrorResponseWriter errorWriter) {
        this.errorWriter = errorWriter;
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        ServerHttpResponse response = exchange.getResponse();
        ServerHttpResponseDecorator decoratedResponse = new ServerHttpResponseDecorator(response) {
            @Override
            public Mono<Void> setComplete() {
                if (!response.isCommitted() && HttpStatus.TOO_MANY_REQUESTS.equals(response.getStatusCode())) {
                    HttpHeaders headers = response.getHeaders();
                    if (headers.getFirst(HttpHeaders.RETRY_AFTER) == null) {
                        headers.set(HttpHeaders.RETRY_AFTER, Long.toString(retryAfterSeconds(headers)));
                    }
                    return errorWriter.write(
                            exchange,
                            HttpStatus.TOO_MANY_REQUESTS,
                            "RATE_LIMITED",
                            "Too many requests. Try again later.");
                }
                return super.setComplete();
            }
        };
        return chain.filter(exchange.mutate().response(decoratedResponse).build());
    }

    /**
     * Whole seconds until the token bucket holds what this request asked for again: the requested
     * tokens over the replenish rate, rounded up, from the numbers the limiter reported for this
     * request (so it follows each route's configuration). One second when they are missing or unusable.
     */
    private static long retryAfterSeconds(HttpHeaders headers) {
        long replenishRate = wholeNumberOrMinusOne(headers.getFirst(RedisRateLimiter.REPLENISH_RATE_HEADER));
        long requestedTokens = wholeNumberOrMinusOne(headers.getFirst(RedisRateLimiter.REQUESTED_TOKENS_HEADER));
        if (replenishRate <= 0 || requestedTokens <= 0) {
            return MIN_RETRY_AFTER_SECONDS;
        }
        return Math.max(MIN_RETRY_AFTER_SECONDS, Math.ceilDiv(requestedTokens, replenishRate));
    }

    private static long wholeNumberOrMinusOne(String value) {
        if (value == null) {
            return -1;
        }
        try {
            return Long.parseLong(value.trim());
        } catch (NumberFormatException ex) {
            return -1;
        }
    }

    @Override
    public int getOrder() {
        // After the parking session cache policy (+3), before authentication (+10) and every route
        // filter, so the RequestRateLimiter completes the decorated response.
        return Ordered.HIGHEST_PRECEDENCE + 4;
    }
}
