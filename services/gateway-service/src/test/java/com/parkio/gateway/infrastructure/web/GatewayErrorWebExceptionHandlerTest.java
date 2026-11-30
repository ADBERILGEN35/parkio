package com.parkio.gateway.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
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
import org.slf4j.LoggerFactory;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpHeaders;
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

    /**
     * #726 review: Spring Cloud Gateway copies a downstream's headers before the body. If the body
     * then fails before its first byte, the error must not go out with the downstream's
     * Content-Length or Content-Encoding.
     */
    @Test
    void aDownstreamBodyThatFailedLeavesNoStaleContentHeaders() throws Exception {
        MockServerWebExchange exchange = exchange("corr-stale-headers");
        HttpHeaders headers = exchange.getResponse().getHeaders();
        headers.setContentLength(1234);
        headers.set(HttpHeaders.CONTENT_ENCODING, "gzip");
        headers.setContentType(MediaType.TEXT_PLAIN);

        handler.handle(exchange, new ResponseStatusException(HttpStatus.BAD_GATEWAY)).block();

        byte[] body = readBytes(exchange);
        assertThat(headers.getContentLength()).isIn(-1L, (long) body.length);
        assertThat(headers.containsHeader(HttpHeaders.CONTENT_ENCODING)).isFalse();
        assertThat(headers.getContentType()).isEqualTo(MediaType.APPLICATION_JSON);
        ApiError error = new ObjectMapper().findAndRegisterModules().readValue(body, ApiError.class);
        assertThat(error.code()).isEqualTo("SERVICE_UNAVAILABLE");
        assertThat(error.traceId()).isEqualTo("corr-stale-headers");
    }

    /**
     * #726 review: a 5xx status (such as a Spring Cloud Gateway response timeout) is logged at WARN
     * without a stack trace, and only an unexpected failure at ERROR with one. Both name the method
     * and the path, without the query.
     */
    @Test
    void a5xxStatusIsAWarningAndOnlyAnUnexpectedFailureAnErrorWithItsStack() {
        Logger logger = (Logger) LoggerFactory.getLogger(GatewayErrorWebExceptionHandler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        try {
            handler.handle(exchange("corr-timeout", "/api/v1/gamification/slow?debug=1"),
                    new ResponseStatusException(HttpStatus.GATEWAY_TIMEOUT, "Response took longer than timeout"))
                    .block();
            handler.handle(exchange("corr-refused", "/api/v1/notifications?page=2"),
                    new ConnectException("Connection refused")).block();
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(appender.list).hasSize(2);
        ILoggingEvent timeout = appender.list.get(0);
        assertThat(timeout.getLevel()).isEqualTo(Level.WARN);
        assertThat(timeout.getThrowableProxy()).isNull();
        assertThat(timeout.getFormattedMessage())
                .contains("504", "GET /api/v1/gamification/slow", "corr-timeout")
                .doesNotContain("debug=1");
        ILoggingEvent refused = appender.list.get(1);
        assertThat(refused.getLevel()).isEqualTo(Level.ERROR);
        assertThat(refused.getThrowableProxy()).isNotNull();
        assertThat(refused.getFormattedMessage())
                .contains("500", "GET /api/v1/notifications", "corr-refused")
                .doesNotContain("page=2");
    }

    @Test
    void anAlreadyCommittedResponseIsLeftAlone() {
        MockServerWebExchange exchange = exchange("corr-committed");
        exchange.getResponse().setComplete().block();
        IllegalStateException failure = new IllegalStateException("after the body was sent");

        assertThatThrownBy(() -> handler.handle(exchange, failure).block()).isSameAs(failure);
    }

    private static MockServerWebExchange exchange(String correlationId) {
        return exchange(correlationId, "/api/v1/parking/spots/nearby");
    }

    private static MockServerWebExchange exchange(String correlationId, String uri) {
        MockServerWebExchange exchange = MockServerWebExchange.from(
                MockServerHttpRequest.method(HttpMethod.GET, uri).build());
        exchange.getAttributes().put(GatewayHeaders.CORRELATION_ID_ATTRIBUTE, correlationId);
        return exchange;
    }

    private static ApiError readBody(MockServerWebExchange exchange) throws Exception {
        return new ObjectMapper().findAndRegisterModules()
                .readValue(new String(readBytes(exchange), StandardCharsets.UTF_8), ApiError.class);
    }

    private static byte[] readBytes(MockServerWebExchange exchange) {
        Flux<DataBuffer> body = exchange.getResponse().getBody();
        DataBuffer buffer = body.single().block();
        assertThat(buffer).isNotNull();
        byte[] bytes = new byte[buffer.readableByteCount()];
        buffer.read(bytes);
        return bytes;
    }
}
