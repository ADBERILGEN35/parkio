package com.parkio.gateway.infrastructure.web;

import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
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
 * stay: the limiter's {@code X-RateLimit-*}, the correlation id and the CORS headers. The parking
 * session routes used to do this on their own (ParkingSessionResponsePolicyGlobalFilter); every
 * route does it now.
 */
@Component
public class RateLimitedResponseGlobalFilter implements GlobalFilter, Ordered {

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

    @Override
    public int getOrder() {
        // After the parking session cache policy (+3), before authentication (+10) and every route
        // filter, so the RequestRateLimiter completes the decorated response.
        return Ordered.HIGHEST_PRECEDENCE + 4;
    }
}
