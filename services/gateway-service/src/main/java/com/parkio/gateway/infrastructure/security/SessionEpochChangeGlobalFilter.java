package com.parkio.gateway.infrastructure.security;

import com.parkio.gateway.infrastructure.client.SessionEpochCache;
import com.parkio.gateway.shared.GatewayHeaders;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import org.springframework.cloud.gateway.filter.GatewayFilterChain;
import org.springframework.cloud.gateway.filter.GlobalFilter;
import org.springframework.core.Ordered;
import org.springframework.http.HttpMethod;
import org.springframework.http.HttpStatusCode;
import org.springframework.http.server.PathContainer;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import org.springframework.web.util.pattern.PathPattern;
import org.springframework.web.util.pattern.PathPatternParser;
import reactor.core.publisher.Mono;

/**
 * Forgets the cached session epoch of the user whose epoch a relayed call has just changed.
 *
 * <p>Without it, "sign out everywhere", a password change, an account deletion or an admin's
 * suspension, session revocation or role change left every other session of that user working
 * until the cached epoch expired (up to the cache TTL), although auth-service had already
 * revoked them. The entry is dropped before the successful answer reaches the client, so the
 * next request of any of those sessions is decided by a fresh lookup. Other gateway instances
 * keep their own entries until the TTL, and so does this one when the epoch changes without a
 * relayed call: a suspension decided on a moderation case reaches auth-service over Kafka.
 */
@Component
public class SessionEpochChangeGlobalFilter implements GlobalFilter, Ordered {

    private record EpochChange(HttpMethod method, PathPattern path, Function<Context, String> affectedUser) {
    }

    private record Context(ServerHttpRequest request, Map<String, String> pathVariables) {
    }

    private static final Function<Context, String> CALLER =
            context -> context.request().getHeaders().getFirst(GatewayHeaders.USER_ID);
    // The cache is keyed by the token subject, a lower-case UUID; auth-service accepts either case here.
    private static final Function<Context, String> TARGET =
            context -> context.pathVariables().get("id").toLowerCase(Locale.ROOT);

    private static final List<EpochChange> CHANGES = changes();

    private final SessionEpochCache epochCache;

    public SessionEpochChangeGlobalFilter(SessionEpochCache epochCache) {
        this.epochCache = epochCache;
    }

    @Override
    public Mono<Void> filter(ServerWebExchange exchange, GatewayFilterChain chain) {
        ServerHttpRequest request = exchange.getRequest();
        PathContainer path = request.getPath().pathWithinApplication();
        for (EpochChange change : CHANGES) {
            PathPattern.PathMatchInfo match = change.method().equals(request.getMethod())
                    ? change.path().matchAndExtract(path) : null;
            if (match != null) {
                String userId = change.affectedUser().apply(new Context(request, match.getUriVariables()));
                if (userId != null && !userId.isBlank()) {
                    exchange.getResponse().beforeCommit(() -> {
                        HttpStatusCode status = exchange.getResponse().getStatusCode();
                        if (status != null && status.is2xxSuccessful()) {
                            epochCache.evict(userId);
                        }
                        return Mono.empty();
                    });
                }
                break;
            }
        }
        return chain.filter(exchange);
    }

    /** The calls after which auth-service has raised the epoch, mirrored from its controllers. */
    private static List<EpochChange> changes() {
        PathPatternParser parser = new PathPatternParser();
        return List.of(
                new EpochChange(HttpMethod.POST, parser.parse("/api/v1/auth/logout-all"), CALLER),
                new EpochChange(HttpMethod.POST, parser.parse("/api/v1/auth/change-password"), CALLER),
                new EpochChange(HttpMethod.DELETE, parser.parse("/api/v1/account"), CALLER),
                new EpochChange(HttpMethod.POST, parser.parse("/api/v1/admin/users/{id}/suspend"), TARGET),
                new EpochChange(HttpMethod.POST, parser.parse("/api/v1/admin/users/{id}/revoke-sessions"), TARGET),
                new EpochChange(HttpMethod.DELETE, parser.parse("/api/v1/admin/users/{id}/sessions/{sessionId}"),
                        TARGET),
                new EpochChange(HttpMethod.POST, parser.parse("/api/v1/admin/users/{id}/roles"), TARGET));
    }

    @Override
    public int getOrder() {
        // After the epoch check (+25): a request refused there changes nothing downstream.
        return Ordered.HIGHEST_PRECEDENCE + 26;
    }
}
