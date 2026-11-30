package com.parkio.auth.infrastructure.web;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.UUID;
import java.util.regex.Pattern;
import org.slf4j.MDC;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Puts the request's correlation id in the MDC (audit events and error bodies read it there) and
 * echoes it. A supplied id is kept only under the gateway's rule (CorrelationIdWebFilter): once
 * trimmed, 1 to 64 characters of {@code A-Z a-z 0-9 . _ : -}. Anything else, or no id, gets a
 * generated one. So a caller that bypasses the gateway cannot overflow the {@code VARCHAR(64)}
 * audit columns {@code admin_audit_events.correlation_id} and {@code trace_id} (#726 review).
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
public class CorrelationIdFilter extends OncePerRequestFilter {

    public static final String HEADER = "X-Correlation-Id";
    public static final String MDC_KEY = "correlationId";

    private static final Pattern ACCEPTED = Pattern.compile("[A-Za-z0-9._:-]{1,64}");

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String traceId = accepted(request.getHeader(HEADER));
        response.setHeader(HEADER, traceId);
        try (MDC.MDCCloseable ignored = MDC.putCloseable(MDC_KEY, traceId)) {
            chain.doFilter(request, response);
        }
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
