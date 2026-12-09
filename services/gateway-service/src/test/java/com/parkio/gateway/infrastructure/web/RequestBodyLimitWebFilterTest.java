package com.parkio.gateway.infrastructure.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.infrastructure.config.RequestBodyLimitProperties;
import java.time.Clock;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.core.io.buffer.DefaultDataBufferFactory;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.mock.http.server.reactive.MockServerHttpRequest;
import org.springframework.mock.web.server.MockServerWebExchange;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * The per-route body limit with its default sizes: 64 KB for every route, 25 MB for the photo
 * upload. A declared length over the limit is refused unread; a streamed body is cut off at it.
 */
class RequestBodyLimitWebFilterTest {

    private static final long JSON_LIMIT = 64 * 1024;
    private static final long UPLOAD_LIMIT = 25 * 1024 * 1024;
    private static final String LOGIN = "/api/v1/auth/login";
    private static final String UPLOAD = "/api/v1/media/upload";

    private final RequestBodyLimitWebFilter filter = new RequestBodyLimitWebFilter(
            new RequestBodyLimitProperties(),
            new GatewayErrorResponseWriter(new ObjectMapper().findAndRegisterModules(),
                    Clock.fixed(Instant.parse("2026-06-09T00:00:00Z"), ZoneOffset.UTC)));
    private final ConsumingChain chain = new ConsumingChain();

    @Test
    void declaredLengthOverTheLimitIsRefusedWithoutReadingTheBody() {
        AtomicBoolean bodyRead = new AtomicBoolean();
        MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest.post(LOGIN)
                .contentLength(JSON_LIMIT + 1)
                .body(Flux.<DataBuffer>empty().doOnSubscribe(subscription -> bodyRead.set(true))));

        filter.filter(exchange, chain).block();

        assertRefused(exchange, "REQUEST_REJECTED");
        assertThat(chain.invoked).isFalse();
        assertThat(bodyRead).isFalse();
    }

    @Test
    void streamedBodyIsCutOffOnceItPassesTheLimit() {
        // No Content-Length, as with chunked transfer encoding.
        MockServerWebExchange exchange = MockServerWebExchange.from(
                MockServerHttpRequest.post(LOGIN).body(chunks(3, 30_000)));

        filter.filter(exchange, chain).block();

        assertRefused(exchange, "REQUEST_REJECTED");
        assertThat(chain.forwardedBytes).hasValue(60_000);
    }

    @Test
    void bodyUpToTheLimitPassesWhole() {
        MockServerWebExchange declared = MockServerWebExchange.from(MockServerHttpRequest.post(LOGIN)
                .contentLength(JSON_LIMIT).body(chunks(2, (int) JSON_LIMIT / 2)));
        MockServerWebExchange streamed = MockServerWebExchange.from(
                MockServerHttpRequest.post(LOGIN).body(chunks(2, (int) JSON_LIMIT / 2)));

        filter.filter(declared, chain).block();
        filter.filter(streamed, chain).block();

        assertThat(declared.getResponse().getStatusCode()).isNull();
        assertThat(streamed.getResponse().getStatusCode()).isNull();
        assertThat(chain.forwardedBytes).hasValue(2 * JSON_LIMIT);
    }

    @Test
    void photoUploadKeepsItsLargeLimit() {
        MockServerWebExchange declared = MockServerWebExchange.from(MockServerHttpRequest.post(UPLOAD)
                .contentLength(UPLOAD_LIMIT).body(Flux.empty()));
        MockServerWebExchange streamed = MockServerWebExchange.from(
                MockServerHttpRequest.post(UPLOAD).body(chunks(3, 30_000)));
        MockServerWebExchange tooLarge = MockServerWebExchange.from(MockServerHttpRequest.post(UPLOAD)
                .contentLength(UPLOAD_LIMIT + 1).body(Flux.empty()));

        filter.filter(declared, chain).block();
        filter.filter(streamed, chain).block();
        filter.filter(tooLarge, chain).block();

        assertThat(declared.getResponse().getStatusCode()).isNull();
        assertThat(streamed.getResponse().getStatusCode()).isNull();
        assertThat(chain.forwardedBytes).hasValue(90_000);
        assertRefused(tooLarge, "FILE_TOO_LARGE");
    }

    @ParameterizedTest(name = "{0} {1} has the small limit")
    @CsvSource({
        "PUT, /api/v1/media/upload",
        "POST, /api/v1/media/upload/",
        "POST, /api/v1/media/upload/extra",
        "POST, /api/v1/media/uploads",
        "POST, /api/v1/media/./upload",
        "POST, /api/v1/media"
    })
    void onlyThePhotoUploadItselfHasTheLargeLimit(String method, String path) {
        MockServerWebExchange exchange = MockServerWebExchange.from(MockServerHttpRequest
                .method(HttpMethod.valueOf(method), path).contentLength(JSON_LIMIT + 1).body(Flux.empty()));

        filter.filter(exchange, chain).block();

        assertRefused(exchange, "REQUEST_REJECTED");
        assertThat(chain.invoked).isFalse();
    }

    private static void assertRefused(MockServerWebExchange exchange, String code) {
        assertThat(exchange.getResponse().getStatusCode()).isEqualTo(HttpStatus.CONTENT_TOO_LARGE);
        assertThat(exchange.getResponse().getBodyAsString().block()).contains("\"code\":\"" + code + "\"");
    }

    private static Flux<DataBuffer> chunks(int count, int size) {
        return Flux.range(0, count).map(index -> DefaultDataBufferFactory.sharedInstance.wrap(new byte[size]));
    }

    /** Reads the request body through to the end, as the routing filter and the controllers do. */
    private static final class ConsumingChain implements WebFilterChain {

        private final AtomicLong forwardedBytes = new AtomicLong();
        private boolean invoked;

        @Override
        public Mono<Void> filter(ServerWebExchange exchange) {
            invoked = true;
            return exchange.getRequest().getBody()
                    .doOnNext(buffer -> {
                        forwardedBytes.addAndGet(buffer.readableByteCount());
                        DataBufferUtils.release(buffer);
                    })
                    .then();
        }
    }
}
