package com.parkio.gateway.infrastructure.web;

import com.parkio.gateway.shared.GatewayHeaders;
import java.util.UUID;
import java.util.regex.Pattern;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import reactor.core.publisher.Mono;

/**
 * Ensures every request carries a correlation id. A client-supplied
 * {@code X-Correlation-Id} is forwarded only if, once trimmed, it is 1 to
 * {@value #MAX_LENGTH} characters of {@code A-Z a-z 0-9 . _ : -} (a UUID, for example).
 * Any other value (control characters such as CR/LF, spaces, non-ASCII, oversized) is
 * replaced by a generated id, as is a missing one: the value is copied into downstream
 * headers, error bodies ({@code traceId}) and logs, so it must not carry log-injection
 * payloads or unbounded data. The id is propagated downstream, stored on the exchange
 * (so error responses can quote it as {@code traceId}), and echoed on the response.
 *
 * <p>A WebFilter, not a Spring Cloud Gateway {@code GlobalFilter}: the gateway's own
 * controllers (the waitlist) and the WebFilters that answer before routing
 * ({@code WaitlistAdminSecurityWebFilter}) never reach the gateway filter chain, and their
 * errors must quote the id as {@code traceId} too (#687). It runs at {@link #ORDER}, before
 * every filter that can write an error, so the id is also set before any routed
 * {@code GlobalFilter} runs. Only {@code ActuatorPublicSurfaceWebFilter}, which answers with a
 * bare 404, runs before it.
 */
@Component
@Order(CorrelationIdWebFilter.ORDER)
public class CorrelationIdWebFilter implements WebFilter {

    /** Right after {@code ActuatorPublicSurfaceWebFilter} ({@link Ordered#HIGHEST_PRECEDENCE}). */
    public static final int ORDER = Ordered.HIGHEST_PRECEDENCE + 1;

    /**
     * The width of the columns that store a request's correlation id: auth-service's
     * {@code admin_audit_events.correlation_id} and {@code trace_id} are {@code VARCHAR(64)} (V20).
     * A longer id used to pass here and then fail the audit insert of an admin action (#722).
     */
    private static final int MAX_LENGTH = 64;

    private static final Pattern ACCEPTED = Pattern.compile("[A-Za-z0-9._:-]{1," + MAX_LENGTH + "}");

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        ServerHttpRequest request = exchange.getRequest();
        String correlationId = accepted(request.getHeaders().getFirst(GatewayHeaders.CORRELATION_ID));

        ServerHttpRequest mutated = request.mutate()
                .header(GatewayHeaders.CORRELATION_ID, correlationId)
                .build();

        exchange.getResponse().getHeaders().set(GatewayHeaders.CORRELATION_ID, correlationId);
        exchange.getAttributes().put(GatewayHeaders.CORRELATION_ID_ATTRIBUTE, correlationId);

        return chain.filter(exchange.mutate().request(mutated).build());
    }

    private static String accepted(String supplied) {
        if (supplied != null) {
            String trimmed = supplied.trim();
            if (ACCEPTED.matcher(trimmed).matches()) {
                return trimmed;
            }
        }
        return UUID.randomUUID().toString();
    }
}
