package com.parkio.gateway.infrastructure.security;

import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import com.parkio.gateway.shared.GatewayHeaders;
import java.util.Optional;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * Edge authentication. For every request this filter:
 * <ol>
 *   <li>strips any client-supplied {@code X-User-*} identity headers — clients must
 *       never control identity (defense in depth, even on public routes);</li>
 *   <li>lets {@link PublicEndpoints public routes} through without a token;</li>
 *   <li>otherwise requires a valid {@code Bearer} access token, rejecting missing
 *       or invalid tokens with a consistent JSON error;</li>
 *   <li>on success, injects the verified identity as trusted {@code X-User-*}
 *       headers for downstream services.</li>
 * </ol>
 *
 * <p>An appeal session (the restricted token of a suspended account) is refused with
 * {@code 403} on every route but {@link AppealSessionRoutes}; where it is allowed only the user
 * id is forwarded, with no roles, and the exchange is marked so the account-status check
 * requires a suspended account.
 *
 * <p>{@code CorrelationIdWebFilter} has already set the correlation id, so error responses
 * carry it. Runs well before the routing filter.
 */
@Component
public class AuthenticationGlobalFilter implements GlobalFilter, Ordered {

    private static final String BEARER_PREFIX = "Bearer ";

    private final PublicEndpoints publicEndpoints;
    private final JwtTokenValidator tokenValidator;
    private final GatewayErrorResponseWriter errorWriter;

    public AuthenticationGlobalFilter(PublicEndpoints publicEndpoints,
                                      JwtTokenValidator tokenValidator,
                                      GatewayErrorResponseWriter errorWriter) {
        this.publicEndpoints = publicEndpoints;
        this.tokenValidator = tokenValidator;
        this.errorWriter = errorWriter;
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        ServerHttpRequest request = exchange.getRequest();

        // Always remove inbound identity headers: a client must never inject them.
        ServerHttpRequest.Builder builder = request.mutate().headers(headers -> {
            headers.remove(GatewayHeaders.USER_ID);
            headers.remove(GatewayHeaders.USER_EMAIL);
            headers.remove(GatewayHeaders.USER_ROLES);
            headers.remove(GatewayHeaders.SESSION_ID);
        });

        if (publicEndpoints.isPublic(request)) {
            return chain.filter(exchange.mutate().request(builder.build()).build());
        }

        String authorization = request.getHeaders().getFirst(HttpHeaders.AUTHORIZATION);
        if (authorization == null || !authorization.startsWith(BEARER_PREFIX)) {
            return errorWriter.write(exchange, HttpStatus.UNAUTHORIZED, "MISSING_TOKEN",
                    "Authentication token is required.");
        }

        String token = authorization.substring(BEARER_PREFIX.length()).trim();
        // Only validation failures map to INVALID_TOKEN; an empty result is also treated as
        // invalid so a request can never complete without a decision. Errors after a successful
        // validation (later filters, routing, the downstream call) are not authentication
        // failures: they propagate to the gateway's error handling (5xx/504), and a response
        // the downstream already committed is never written over.
        return tokenValidator.validate(token)
                .map(Optional::of)
                .onErrorResume(ex -> Mono.just(Optional.empty()))
                .defaultIfEmpty(Optional.empty())
                .flatMap(user -> user.isPresent()
                        ? forwardWithIdentity(exchange, chain, builder, user.get())
                        : errorWriter.write(exchange, HttpStatus.UNAUTHORIZED, "INVALID_TOKEN",
                                "Authentication token is invalid or expired."));
    }

    private Mono<Void> forwardWithIdentity(ServerWebExchange exchange, GatewayFilterChain chain,
                                           ServerHttpRequest.Builder builder, AuthenticatedUser user) {
        if (user.appealSession()) {
            return forwardAppealSession(exchange, chain, builder, user);
        }
        builder.header(GatewayHeaders.USER_ID, user.userId());
        if (user.email() != null) {
            builder.header(GatewayHeaders.USER_EMAIL, user.email());
        }
        builder.header(GatewayHeaders.USER_ROLES, String.join(",", user.roles()));
        if (user.sessionId() != null) {
            builder.header(GatewayHeaders.SESSION_ID, user.sessionId());
        }
        // Stash the token's session epoch for the downstream revocation check.
        // An exchange attribute (not a header) keeps it gateway-only; mutated
        // exchanges share the attribute map, so the later filter still sees it.
        if (user.sessionEpoch() != null) {
            exchange.getAttributes()
                    .put(GatewayHeaders.TOKEN_SESSION_EPOCH_ATTRIBUTE, user.sessionEpoch());
        }
        return chain.filter(exchange.mutate().request(builder.build()).build());
    }

    private Mono<Void> forwardAppealSession(ServerWebExchange exchange, GatewayFilterChain chain,
                                            ServerHttpRequest.Builder builder, AuthenticatedUser user) {
        ServerHttpRequest request = exchange.getRequest();
        if (!AppealSessionRoutes.allows(request.getMethod(), request.getPath().pathWithinApplication())) {
            return errorWriter.write(exchange, HttpStatus.FORBIDDEN, "FORBIDDEN",
                    "You do not have permission to access this resource.");
        }
        builder.header(GatewayHeaders.USER_ID, user.userId());
        builder.header(GatewayHeaders.USER_ROLES, "");
        exchange.getAttributes().put(GatewayHeaders.APPEAL_SESSION_ATTRIBUTE, Boolean.TRUE);
        // A missing claim is epoch 0, as for any token; the epoch check then decides.
        exchange.getAttributes().put(GatewayHeaders.TOKEN_SESSION_EPOCH_ATTRIBUTE,
                user.sessionEpoch() == null ? 0L : user.sessionEpoch());
        return chain.filter(exchange.mutate().request(builder.build()).build());
    }

    @Override
    public int getOrder() {
        return Ordered.HIGHEST_PRECEDENCE + 10;
    }
}
