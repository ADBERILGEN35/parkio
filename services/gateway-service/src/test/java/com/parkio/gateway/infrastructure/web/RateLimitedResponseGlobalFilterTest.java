package com.parkio.gateway.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.shared.GatewayHeaders;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.Map;
import java.util.function.Function;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.ratelimit.RedisRateLimiter;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * The edge limiter's 429 tells the caller how long to wait: the time the token bucket needs to
 * refill what this request asks for, from the numbers the limiter reported for this request. A 429
 * the gateway did not create (a downstream service's own) passes through as it came.
 */
class RateLimitedResponseGlobalFilterTest {

    private final RateLimitedResponseGlobalFilter filter = new RateLimitedResponseGlobalFilter(
            new GatewayErrorResponseWriter(
                    new ObjectMapper().findAndRegisterModules(),
                    Clock.fixed(Instant.parse("2026-12-10T12:00:00Z"), ZoneOffset.UTC)));

    @ParameterizedTest(name = "replenish {0}/s, requested {1} -> Retry-After {2}")
    @CsvSource({
            "1, 1, 1",
            "5, 1, 1",
            "30, 1, 1",
            "2, 5, 3",
            "3, 10, 4",
            "10, 20, 2",
            "1, 60, 60",
    })
    void theLimitersDenialSaysWhenTheBucketHoldsThisRequestAgain(String replenishRate, String requestedTokens,
            String expectedSeconds) throws Exception {
        MockServerWebExchange exchange = exchange();

        run(exchange, limiterDenial(Map.of(
                RedisRateLimiter.REMAINING_HEADER, "0",
                RedisRateLimiter.BURST_CAPACITY_HEADER, "60",
                RedisRateLimiter.REPLENISH_RATE_HEADER, replenishRate,
                RedisRateLimiter.REQUESTED_TOKENS_HEADER, requestedTokens)));

        HttpHeaders headers = exchange.getResponse().getHeaders();
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(headers.get(HttpHeaders.RETRY_AFTER)).containsExactly(expectedSeconds);
        assertThat(headers.getFirst(RedisRateLimiter.REMAINING_HEADER)).isEqualTo("0");
        assertThat(headers.getFirst(RedisRateLimiter.BURST_CAPACITY_HEADER)).isEqualTo("60");
        assertThat(headers.getFirst(RedisRateLimiter.REPLENISH_RATE_HEADER)).isEqualTo(replenishRate);
        assertThat(headers.getFirst(RedisRateLimiter.REQUESTED_TOKENS_HEADER)).isEqualTo(requestedTokens);
        assertThat(body(exchange)).contains("\"code\":\"RATE_LIMITED\"", "\"traceId\":\"corr-429\"");
    }

    @Test
    void withoutTheLimitersNumbersTheDenialAsksForOneSecond() throws Exception {
        MockServerWebExchange exchange = exchange();

        run(exchange, limiterDenial(Map.of()));

        assertThat(exchange.getResponse().getHeaders().get(HttpHeaders.RETRY_AFTER)).containsExactly("1");
        assertThat(body(exchange)).contains("\"code\":\"RATE_LIMITED\"");
    }

    @ParameterizedTest(name = "replenish \"{0}\", requested \"{1}\" -> Retry-After 1")
    @CsvSource({
            "0, 1",
            "-2, 1",
            "abc, 1",
            "5, 0",
            "5, ''",
    })
    void unusableLimiterNumbersFallBackToOneSecond(String replenishRate, String requestedTokens) {
        MockServerWebExchange exchange = exchange();

        run(exchange, limiterDenial(Map.of(
                RedisRateLimiter.REPLENISH_RATE_HEADER, replenishRate,
                RedisRateLimiter.REQUESTED_TOKENS_HEADER, requestedTokens)));

        assertThat(exchange.getResponse().getHeaders().get(HttpHeaders.RETRY_AFTER)).containsExactly("1");
    }

    @Test
    void aDownstreamServicesOwn429PassesThroughUnchanged() throws Exception {
        MockServerWebExchange exchange = exchange();
        String downstreamBody = "{\"code\":\"DAILY_UPLOAD_LIMIT_REACHED\",\"message\":\"Daily upload limit reached.\"}";

        run(exchange, response -> {
            response.setStatusCode(HttpStatus.TOO_MANY_REQUESTS);
            response.getHeaders().setContentType(MediaType.APPLICATION_JSON);
            response.getHeaders().set(HttpHeaders.RETRY_AFTER, "41234");
            response.getHeaders().set(RedisRateLimiter.REPLENISH_RATE_HEADER, "2");
            response.getHeaders().set(RedisRateLimiter.REQUESTED_TOKENS_HEADER, "1");
            DataBuffer buffer = response.bufferFactory().wrap(downstreamBody.getBytes(StandardCharsets.UTF_8));
            return response.writeWith(Mono.just(buffer));
        });

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(exchange.getResponse().getHeaders().get(HttpHeaders.RETRY_AFTER)).containsExactly("41234");
        assertThat(body(exchange)).isEqualTo(downstreamBody);
    }

    private static MockServerWebExchange exchange() {
        MockServerWebExchange exchange = MockServerWebExchange.from(
                MockServerHttpRequest.method(HttpMethod.POST, "/api/v1/auth/forgot-password").build());
        exchange.getAttributes().put(GatewayHeaders.CORRELATION_ID_ATTRIBUTE, "corr-429");
        return exchange;
    }

    /** What Spring Cloud Gateway's RequestRateLimiter does on a denial: its headers, 429, no body. */
    private static Function<ServerHttpResponse, Mono<Void>> limiterDenial(Map<String, String> limiterHeaders) {
        return response -> {
            limiterHeaders.forEach((name, value) -> response.getHeaders().add(name, value));
            response.setStatusCode(HttpStatus.TOO_MANY_REQUESTS);
            return response.setComplete();
        };
    }

    private void run(MockServerWebExchange exchange, Function<ServerHttpResponse, Mono<Void>> downstream) {
        GatewayFilterChain chain = filtered -> downstream.apply(filtered.getResponse());
        filter.filter(exchange, chain).block();
    }

    private static String body(MockServerWebExchange exchange) {
        DataBuffer joined = DataBufferUtils.join(exchange.getResponse().getBody()).block();
        assertThat(joined).isNotNull();
        return joined.toString(StandardCharsets.UTF_8);
    }
}
