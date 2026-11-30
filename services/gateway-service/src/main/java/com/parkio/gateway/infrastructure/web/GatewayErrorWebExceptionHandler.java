package com.parkio.gateway.infrastructure.web;

import com.parkio.gateway.shared.ApiError;
import com.parkio.gateway.shared.GatewayHeaders;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.webflux.error.ErrorWebExceptionHandler;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;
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
 * bean exists, and this one runs first anyway (order -2; Boot's is -1). The status is kept, and so
 * are the exception's headers, such as a 405's {@code Allow}. The code comes from the status and is
 * in the shared error catalogue. The message never carries the exception's text. Every 5xx is
 * SERVICE_UNAVAILABLE: the apps showed "service temporarily unavailable" for a gateway 5xx before,
 * and the catalogue's text for that code says the same.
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
        HttpStatusCode status = ex instanceof ResponseStatusException responseStatus
                ? responseStatus.getStatusCode()
                : HttpStatus.INTERNAL_SERVER_ERROR;
        Object traceId = exchange.getAttributes().get(GatewayHeaders.CORRELATION_ID_ATTRIBUTE);
        if (status.is5xxServerError()) {
            log.error("Gateway error {} (traceId {})", status.value(), traceId, ex);
        } else {
            log.debug("Gateway error {} (traceId {}): {}", status.value(), traceId, ex.toString());
        }
        if (ex instanceof ResponseStatusException responseStatus) {
            exchange.getResponse().getHeaders().addAll(responseStatus.getHeaders());
        }
        return errorWriter.write(exchange, status, codeFor(status), messageFor(status));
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
