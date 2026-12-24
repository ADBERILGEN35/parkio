package com.parkio.gateway.infrastructure.waitlist;

import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.transaction.CannotCreateTransactionException;
import org.springframework.transaction.TransactionSystemException;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.server.WebFilter;
import org.springframework.web.server.WebFilterChain;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;
import reactor.core.publisher.Mono;

/**
 * Answers 503 for the waitlist while its database cannot be used: from the start on, or because it went away later.
 * Runs after CORS and after the check of the admin endpoints' tokens, so the marketing site can read the answer and
 * nobody gets a 503 instead of a 401 or 403.
 */
@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 6)
public class WaitlistAvailabilityWebFilter implements WebFilter {

    private static final Logger log = LoggerFactory.getLogger(WaitlistAvailabilityWebFilter.class);
    private static final PathPattern WAITLIST = PathPatternParser.defaultInstance.parse("/api/v1/waitlist/**");

    private final WaitlistAvailability waitlist;
    private final GatewayErrorResponseWriter errorWriter;

    public WaitlistAvailabilityWebFilter(WaitlistAvailability waitlist, GatewayErrorResponseWriter errorWriter) {
        this.waitlist = waitlist;
        this.errorWriter = errorWriter;
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, WebFilterChain chain) {
        if (!WAITLIST.matches(exchange.getRequest().getPath().pathWithinApplication())) {
            return chain.filter(exchange);
        }
        if (!waitlist.isAvailable()) {
            return unavailable(exchange);
        }
        return chain.filter(exchange).onErrorResume(
                ex -> isDatabaseAway(ex) && !exchange.getResponse().isCommitted(),
                ex -> {
                    log.warn("Waitlist request answered 503, its database is away; cause={}",
                            ex.getClass().getSimpleName());
                    return unavailable(exchange);
                });
    }

    /** The last of the three: the connection broke within a transaction, which then could not be ended either. */
    private static boolean isDatabaseAway(Throwable ex) {
        return ex instanceof DataAccessResourceFailureException || ex instanceof CannotCreateTransactionException
                || ex instanceof TransactionSystemException;
    }

    private Mono<Void> unavailable(ServerWebExchange exchange) {
        return errorWriter.write(exchange, HttpStatus.SERVICE_UNAVAILABLE, "SERVICE_UNAVAILABLE",
                "Service is temporarily unavailable. Please try again.");
    }
}
