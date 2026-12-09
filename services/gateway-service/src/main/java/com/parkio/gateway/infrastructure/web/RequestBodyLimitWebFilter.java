package com.parkio.gateway.infrastructure.web;

import com.parkio.gateway.infrastructure.config.CorsConfig;
import com.parkio.gateway.infrastructure.config.RequestBodyLimitProperties;
import java.util.concurrent.atomic.AtomicLong;
import org.springframework.core.annotation.Order;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.core.io.buffer.DataBufferUtils;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.http.server.reactive.ServerHttpRequestDecorator;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ContentTooLargeException;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Flux;
import reactor.core.publisher.Mono;

/**
 * Refuses a request body larger than its kind of route may carry, before any of it is decoded
 * or forwarded: the photo upload keeps a large limit, every other route gets a small one. A
 * declared {@code Content-Length} over the limit is refused without reading the body. A body
 * without one (chunked) is counted as it streams and cut off at the limit, so a service never
 * receives more than the limit either way.
 *
 * <p>A WebFilter, so the gateway's own controllers are covered as well as the routed services.
 * It runs right after CORS: a browser can read the refusal, and nothing has looked at the body.
 */
@Component
@Order(RequestBodyLimitWebFilter.ORDER)
public class RequestBodyLimitWebFilter implements WebFilter {

    public static final int ORDER = CorsConfig.ORDER + 1;

    /** The only route that carries a file. The routing predicates match this same raw path. */
    static final String UPLOAD_PATH = "/api/v1/media/upload";

    private final RequestBodyLimitProperties properties;
    private final GatewayErrorResponseWriter errorWriter;

    public RequestBodyLimitWebFilter(RequestBodyLimitProperties properties, GatewayErrorResponseWriter errorWriter) {
        this.properties = properties;
        this.errorWriter = errorWriter;
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        ServerHttpRequest request = exchange.getRequest();
        boolean upload = HttpMethod.POST.equals(request.getMethod())
                && UPLOAD_PATH.equals(request.getURI().getRawPath());
        long limit = (upload ? properties.getUploadMaxSize() : properties.getMaxSize()).toBytes();
        if (request.getHeaders().getContentLength() > limit) {
            return reject(exchange, upload);
        }

        AtomicLong received = new AtomicLong();
        ServerHttpRequest counted = new ServerHttpRequestDecorator(request) {
            @Override
            public Flux<DataBuffer> getBody() {
                return super.getBody().map(buffer -> {
                    if (received.addAndGet(buffer.readableByteCount()) > limit) {
                        DataBufferUtils.release(buffer);
                        throw new BodyOverLimitException();
                    }
                    return buffer;
                });
            }
        };
        // Whatever the cut-off surfaced as on its way back (the routing client may wrap it), the
        // cause is the oversized body. Once a response has started there is nothing left to say.
        return chain.filter(exchange.mutate().request(counted).build())
                .onErrorResume(ex -> received.get() > limit && !exchange.getResponse().isCommitted()
                        ? reject(exchange, upload)
                        : Mono.error(ex));
    }

    private Mono<Void> reject(ServerWebExchange exchange, boolean upload) {
        return upload
                ? errorWriter.write(exchange, HttpStatus.CONTENT_TOO_LARGE, "FILE_TOO_LARGE",
                        "The file is too large.")
                : errorWriter.write(exchange, HttpStatus.CONTENT_TOO_LARGE, "REQUEST_REJECTED",
                        "The request body is too large.");
    }

    /** Without a stack trace: the routing client logs it for every request it cuts off. */
    private static final class BodyOverLimitException extends ContentTooLargeException {

        BodyOverLimitException() {
            super(null);
        }

        @Override
        public synchronized Throwable fillInStackTrace() {
            return this;
        }
    }
}
