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
import io.netty.channel.ConnectTimeoutException;
import java.net.ConnectException;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.slf4j.LoggerFactory;
import org.springframework.cloud.gateway.route.Route;
import org.springframework.cloud.gateway.support.ServerWebExchangeUtils;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.ErrorResponseException;
import org.springframework.web.bind.annotation.ResponseStatus;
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

    /** X-23: the other ways a service cannot be reached are in {@code AuthenticatedDownstreamFailureHttpIT}. */
    @Test
    void aServiceThatDoesNotAcceptTheConnectionInTimeIsA503WithoutTheExceptionText() throws Exception {
        MockServerWebExchange exchange = routed("corr-downstream");

        handler.handle(exchange, new ConnectTimeoutException(
                "connection timed out after 2000 ms: localhost/127.0.0.1:8083")).block();

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.SERVICE_UNAVAILABLE);
        ApiError body = readBody(exchange);
        assertThat(body.code()).isEqualTo("SERVICE_UNAVAILABLE");
        assertThat(body.message()).isEqualTo("Service is temporarily unavailable. Please try again.");
        assertThat(body.traceId()).isEqualTo("corr-downstream");
        assertThat(body.toString()).doesNotContain("localhost", "8083", "timed out");
    }

    /** X-23: only the network failure of a routed call whose service has not answered yet is a 503. */
    @Test
    void anyOtherUndeclaredFailureStaysA500() {
        MockServerWebExchange notAnIoFailure = routed("corr-bug");
        handler.handle(notAnIoFailure, new IllegalStateException("bug")).block();
        assertThat(notAnIoFailure.getResponse().getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);

        MockServerWebExchange noRoute = exchange("corr-no-route");
        handler.handle(noRoute, new ConnectException("Connection refused")).block();
        assertThat(noRoute.getResponse().getStatusCode()).isEqualTo(HttpStatus.INTERNAL_SERVER_ERROR);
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

    /** #734: an ErrorResponse that is not a ResponseStatusException gives its status and headers. */
    @Test
    void anErrorResponseGivesItsStatusAndHeaders() throws Exception {
        MockServerWebExchange exchange = exchange("corr-error-response");
        ErrorResponseException conflict = new ErrorResponseException(HttpStatus.CONFLICT);
        conflict.getHeaders().set(HttpHeaders.RETRY_AFTER, "30");

        handler.handle(exchange, conflict).block();

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(exchange.getResponse().getHeaders().getFirst(HttpHeaders.RETRY_AFTER)).isEqualTo("30");
        ApiError body = readBody(exchange);
        assertThat(body.code()).isEqualTo("CONFLICT");
        assertThat(body.traceId()).isEqualTo("corr-error-response");
    }

    /**
     * #734: without an ErrorResponse, a {@code @ResponseStatus} on the exception's class, or on a
     * superclass, gives the status, as Spring Boot's default handler honoured it.
     */
    @Test
    void aResponseStatusAnnotationGivesTheStatusAlsoToASubclass() throws Exception {
        MockServerWebExchange annotated = exchange("corr-annotated");
        handler.handle(annotated, new QuotaExceededException()).block();
        assertThat(annotated.getResponse().getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        assertThat(readBody(annotated).code()).isEqualTo("RATE_LIMITED");

        MockServerWebExchange inherited = exchange("corr-inherited");
        handler.handle(inherited, new DailyQuotaExceededException()).block();
        assertThat(inherited.getResponse().getStatusCode()).isEqualTo(HttpStatus.TOO_MANY_REQUESTS);
        ApiError body = readBody(inherited);
        assertThat(body.code()).isEqualTo("RATE_LIMITED");
        assertThat(body.message()).doesNotContain("quota");
    }

    /** #734: a 5xx the exception declares is a warning without a stack, like a ResponseStatusException 5xx. */
    @Test
    void aDeclaredServerErrorIsAWarningWithoutAStack() throws Exception {
        Logger logger = (Logger) LoggerFactory.getLogger(GatewayErrorWebExceptionHandler.class);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        logger.addAppender(appender);
        MockServerWebExchange exchange = exchange("corr-declared-502");
        try {
            handler.handle(exchange, new UpstreamRefusedException()).block();
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.BAD_GATEWAY);
        assertThat(readBody(exchange).code()).isEqualTo("SERVICE_UNAVAILABLE");
        assertThat(appender.list).singleElement().satisfies(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getThrowableProxy()).isNull();
            assertThat(event.getFormattedMessage()).contains("502", "corr-declared-502");
        });
    }

    @Test
    void anAlreadyCommittedResponseIsLeftAlone() {
        MockServerWebExchange exchange = exchange("corr-committed");
        exchange.getResponse().setComplete().block();
        IllegalStateException failure = new IllegalStateException("after the body was sent");

        assertThatThrownBy(() -> handler.handle(exchange, failure).block()).isSameAs(failure);
    }

    @ResponseStatus(HttpStatus.TOO_MANY_REQUESTS)
    private static class QuotaExceededException extends RuntimeException {
        QuotaExceededException() {
            super("quota exceeded");
        }
    }

    private static final class DailyQuotaExceededException extends QuotaExceededException {
    }

    @ResponseStatus(HttpStatus.BAD_GATEWAY)
    private static final class UpstreamRefusedException extends RuntimeException {
        UpstreamRefusedException() {
            super("upstream refused");
        }
    }

    private static MockServerWebExchange routed(String correlationId) {
        MockServerWebExchange exchange = exchange(correlationId);
        exchange.getAttributes().put(ServerWebExchangeUtils.GATEWAY_ROUTE_ATTR,
                Route.async().id("parking-service").uri("http://parking-service:8083").predicate(any -> true).build());
        return exchange;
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
