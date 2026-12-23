package com.parkio.gateway.infrastructure.web;

import com.parkio.gateway.shared.ApiError;
import com.parkio.gateway.shared.GatewayHeaders;
import java.io.IOException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.webflux.error.ErrorWebExceptionHandler;
import org.springframework.cloud.gateway.support.ServerWebExchangeUtils;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.stereotype.Component;
import org.springframework.web.ErrorResponse;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Writes every error that no filter or handler of the gateway answered as an {@link ApiError}, with
 * the request's correlation id as {@code traceId} (#722). Examples are a request parameter that does
 * not parse (400), a path that no route or handler serves (404), a wrong method (405) and a proxied
 * call that failed (5xx). These used to reach Spring Boot's default handler, whose body has neither
 * a {@code code} nor a {@code traceId}, so the apps could neither read it nor quote its id.
 *
 * <p>It replaces that handler: Boot defines its own only when no {@link ErrorWebExceptionHandler}
 * bean exists, and this one runs first anyway (order -2; Boot's is -1). The status is the one the
 * exception declares, as Boot's handler took it (#734): an {@link ErrorResponse}'s, with its
 * headers (every {@code ResponseStatusException} is one, and a 405 carries {@code Allow}); else a
 * {@link ResponseStatus} on the exception's class or a superclass; else 503 when the service behind
 * the route could not be reached (X-23); else 500. The code comes from the status and is in the
 * shared error catalogue. The message never carries the exception's text.
 * Every 5xx is SERVICE_UNAVAILABLE: the apps showed "service temporarily unavailable" for a gateway
 * 5xx before, and the catalogue's text for that code says the same.
 *
 * <p>A declared 5xx status, such as a Spring Cloud Gateway response timeout, and a service that could
 * not be reached are logged at WARN without a stack trace; only an unexpected failure is logged at
 * ERROR with its stack. All name the method and the path, without the query.
 */
@Component
@Order(-2)
public class GatewayErrorWebExceptionHandler implements ErrorWebExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GatewayErrorWebExceptionHandler.class);

    private final GatewayErrorResponseWriter errorWriter;

    public GatewayErrorWebExceptionHandler(GatewayErrorResponseWriter errorWriter) {
        this.errorWriter = errorWriter;
    }

    @Override
    public Mono<Void> handle(ServerWebExchange exchange, Throwable ex) {
        if (exchange.getResponse().isCommitted()) {
            return Mono.error(ex);
        }
        HttpStatusCode expected = declaredStatus(ex);
        if (expected == null && isServiceUnreachable(exchange, ex)) {
            expected = HttpStatus.SERVICE_UNAVAILABLE;
        }
        HttpStatusCode status = expected != null ? expected : HttpStatus.INTERNAL_SERVER_ERROR;
        Object traceId = exchange.getAttributes().get(GatewayHeaders.CORRELATION_ID_ATTRIBUTE);
        String request = exchange.getRequest().getMethod() + " " + exchange.getRequest().getPath().value();
        if (expected == null) {
            log.error("Gateway error {} for {} (traceId {})", status.value(), request, traceId, ex);
        } else if (status.is5xxServerError()) {
            log.warn("Gateway error {} for {} (traceId {}): {}", status.value(), request, traceId, ex.toString());
        } else {
            log.debug("Gateway error {} for {} (traceId {}): {}", status.value(), request, traceId, ex.toString());
        }
        HttpHeaders headers = exchange.getResponse().getHeaders();
        // A proxied response whose body failed before its first byte still has the downstream's
        // Content-Length and Content-Encoding; they do not describe the error body (#726 review).
        headers.clearContentHeaders();
        if (ex instanceof ErrorResponse errorResponse) {
            headers.addAll(errorResponse.getHeaders());
        }
        return errorWriter.write(exchange, status, codeFor(status), messageFor(status));
    }

    /**
     * The status the exception declares: an {@link ErrorResponse}'s, else a {@link ResponseStatus}
     * on its class or a superclass. Null when it declares none.
     */
    private static HttpStatusCode declaredStatus(Throwable ex) {
        if (ex instanceof ErrorResponse errorResponse) {
            return errorResponse.getStatusCode();
        }
        ResponseStatus responseStatus = AnnotatedElementUtils.findMergedAnnotation(ex.getClass(), ResponseStatus.class);
        return responseStatus == null ? null : responseStatus.code();
    }

    /**
     * Whether the routed call failed on the network before the service answered: the connection was refused,
     * not opened in time or ended without an answer, or the service's name is not known. All of these arrive
     * as an {@link IOException}, and a service that restarts causes them.
     */
    private static boolean isServiceUnreachable(ServerWebExchange exchange, Throwable ex) {
        return ex instanceof IOException
                && exchange.getAttribute(ServerWebExchangeUtils.GATEWAY_ROUTE_ATTR) != null
                && exchange.getAttribute(ServerWebExchangeUtils.CLIENT_RESPONSE_ATTR) == null;
    }

    static String codeFor(HttpStatusCode status) {
        return switch (status.value()) {
            case 400 -> "BAD_REQUEST";
            case 401 -> "UNAUTHORIZED";
            case 403 -> "FORBIDDEN";
            case 404 -> "NOT_FOUND";
            case 405 -> "METHOD_NOT_ALLOWED";
            case 409 -> "CONFLICT";
            case 429 -> "RATE_LIMITED";
            default -> status.is5xxServerError() ? "SERVICE_UNAVAILABLE" : "REQUEST_REJECTED";
        };
    }

    static String messageFor(HttpStatusCode status) {
        return switch (status.value()) {
            case 400 -> "Request is malformed or invalid.";
            case 401 -> "Authentication is required.";
            case 403 -> "You do not have permission to access this resource.";
            case 404 -> "Resource not found.";
            case 405 -> "HTTP method not allowed for this resource.";
            case 409 -> "The request conflicts with the current state.";
            case 429 -> "Too many requests. Try again later.";
            default -> status.is5xxServerError()
                    ? "Service is temporarily unavailable. Please try again."
                    : "The request was rejected.";
        };
    }
}
