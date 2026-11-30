package com.parkio.gateway.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.shared.ApiError;
import com.parkio.gateway.shared.GatewayHeaders;
import java.net.ConnectException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.server.ResponseStatusException;
import reactor.core.publisher.Flux;

/**
 * #722: every error that no filter or handler answered is an ApiError with the request's traceId.
 * The full-context cases (an input error, a 405, an unknown path) are in
 * {@code WaitlistAdminAccessControlIntegrationTest}; the 5xx answers are here, because reaching one
 * end to end needs an unreachable downstream behind the Redis rate limiter.
 */
class GatewayErrorWebExceptionHandlerTest {

    private final GatewayErrorWebExceptionHandler handler = new GatewayErrorWebExceptionHandler(
            new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(),
                    Clock.fixed(Instant.parse("2026-11-30T12:00:00Z"), ZoneOffset.UTC)));

    @ParameterizedTest(name = "{0} keeps its status and gets the code {1}")
    @CsvSource({
            "400, BAD_REQUEST",
            "401, UNAUTHORIZED",
            "403, FORBIDDEN",
            "404, NOT_FOUND",
            "405, METHOD_NOT_ALLOWED",
            "409, CONFLICT",
            "415, REQUEST_REJECTED",
            "429, RATE_LIMITED",
            "500, SERVICE_UNAVAILABLE",
            "502, SERVICE_UNAVAILABLE",
            "503, SERVICE_UNAVAILABLE",
            "504, SERVICE_UNAVAILABLE",
    })
    void aStatusErrorKeepsItsStatusAndGetsACataloguedCode(int status, String code) throws Exception {
        MockServerWebExchange exchange = exchange("corr-status-" + status);

        handler.handle(exchange, new ResponseStatusException(HttpStatusCode.valueOf(status), "internal detail"))
                .block();

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatusCode.valueOf(status));
        assertThat(exchange.getResponse().getHeaders().getContentType()).isEqualTo(MediaType.APPLICATION_JSON);
        ApiError body = readBody(exchange);
        assertThat(body.code()).isEqualTo(code);
        assertThat(body.traceId()).isEqualTo("corr-status-" + status);
        assertThat(body.message()).isNotBlank().doesNotContain("internal detail");
    }

    @Test
    void aFailedProxiedCallIsA500WithoutTheExceptionText() throws Exception {
        MockServerWebExchange exchange = exchange("corr-downstream");

        handler.handle(exchange, new ConnectException("Connection refused: localhost/127.0.0.1:8083")).block();

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
        ApiError body = readBody(exchange);
        assertThat(body.code()).isEqualTo("SERVICE_UNAVAILABLE");
        assertThat(body.message()).isEqualTo("Service is temporarily unavailable. Please try again.");
        assertThat(body.traceId()).isEqualTo("corr-downstream");
        assertThat(body.toString()).doesNotContain("localhost", "8083", "Connection refused");
    }

    @Test
    void anAlreadyCommittedResponseIsLeftAlone() {
        MockServerWebExchange exchange = exchange("corr-committed");
        exchange.getResponse().setComplete().block();
        IllegalStateException failure = new IllegalStateException("after the body was sent");

        assertThatThrownBy(() -> handler.handle(exchange, failure).block()).isSameAs(failure);
    }

    private static MockServerWebExchange exchange(String correlationId) {
        MockServerWebExchange exchange = MockServerWebExchange.from(
                MockServerHttpRequest.method(HttpMethod.GET, "/api/v1/parking/spots/nearby").build());
        exchange.getAttributes().put(GatewayHeaders.CORRELATION_ID_ATTRIBUTE, correlationId);
        return exchange;
    }

    private static ApiError readBody(MockServerWebExchange exchange) throws Exception {
        Flux<DataBuffer> body = exchange.getResponse().getBody();
        DataBuffer buffer = body.single().block();
        assertThat(buffer).isNotNull();
        byte[] bytes = new byte[buffer.readableByteCount()];
        buffer.read(bytes);
        return new ObjectMapper().findAndRegisterModules()
                .readValue(new String(bytes, StandardCharsets.UTF_8), ApiError.class);
    }
}
