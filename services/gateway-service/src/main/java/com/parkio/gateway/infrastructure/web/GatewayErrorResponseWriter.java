package com.parkio.gateway.infrastructure.web;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.gateway.shared.ApiError;
import com.parkio.gateway.shared.GatewayHeaders;
import java.nio.charset.StandardCharsets;
import java.time.Clock;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.io.buffer.DataBuffer;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.MediaType;
import org.springframework.http.server.reactive.ServerHttpResponse;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Writes a consistent JSON {@link ApiError} directly to the response when the edge
 * rejects a request (e.g. missing/invalid token), without proxying downstream. The
 * resolved correlation id is echoed as {@code traceId} (ai-context/04). An error written
 * before {@link CorrelationIdWebFilter} assigned the request an id gets one here, echoed
 * like any other, so every error the gateway writes carries a {@code traceId} (#722).
 */
@Component
public class GatewayErrorResponseWriter {

    private static final Logger log = LoggerFactory.getLogger(GatewayErrorResponseWriter.class);

    private final ObjectMapper objectMapper;
    private final Clock clock;

    public GatewayErrorResponseWriter(ObjectMapper objectMapper, Clock clock) {
        this.objectMapper = objectMapper;
        this.clock = clock;
    }

    public Mono<Void> write(ServerWebExchange exchange, HttpStatusCode status, String code, String message) {
        ServerHttpResponse response = exchange.getResponse();
        response.setStatusCode(status);
        response.getHeaders().setContentType(MediaType.APPLICATION_JSON);

        String correlationId = (String) exchange.getAttributes().get(GatewayHeaders.CORRELATION_ID_ATTRIBUTE);
        if (correlationId == null) {
            correlationId = UUID.randomUUID().toString();
            exchange.getAttributes().put(GatewayHeaders.CORRELATION_ID_ATTRIBUTE, correlationId);
            response.getHeaders().set(GatewayHeaders.CORRELATION_ID, correlationId);
        }
        ApiError body = new ApiError(code, message, correlationId, clock.instant());

        byte[] bytes;
        try {
            bytes = objectMapper.writeValueAsBytes(body);
        } catch (JsonProcessingException ex) {
            log.error("Failed to serialize gateway error response", ex);
            bytes = ("{\"code\":\"" + code + "\"}").getBytes(StandardCharsets.UTF_8);
        }
        DataBuffer buffer = response.bufferFactory().wrap(bytes);
        return response.writeWith(Mono.just(buffer));
    }
}
