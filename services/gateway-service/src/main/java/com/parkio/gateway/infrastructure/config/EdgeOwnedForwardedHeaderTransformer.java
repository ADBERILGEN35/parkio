package com.parkio.gateway.infrastructure.config;

import java.util.List;
import org.springframework.http.HttpHeaders;
import org.springframework.http.server.reactive.ServerHttpRequest;
import org.springframework.web.server.adapter.ForwardedHeaderTransformer;

/**
 * The framework forwarded-header transformer, limited to the headers the edge owns
 * (CL-F15, PR #306 review B1).
 *
 * <p>The edge (Caddy) replaces {@code X-Forwarded-For}, {@code X-Forwarded-Proto} and
 * {@code X-Forwarded-Host} for every untrusted client and passes every other forwarded header
 * through, so those carry whatever the client sent. Spring's {@link ForwardedHeaderTransformer}
 * would act on them: {@code Forwarded: for=...} wins over {@code X-Forwarded-For} for the peer
 * address the per-client limits are keyed on, and {@code X-Forwarded-Prefix} puts the request
 * under a context path, after which routing (the whole path) and the security filters (the path
 * within the application) no longer look at the same path. This transformer drops them before
 * delegating.
 */
public class EdgeOwnedForwardedHeaderTransformer extends ForwardedHeaderTransformer {

    static final String FORWARDED = "Forwarded";

    /** Every header the framework transformer reads that the edge neither sets nor strips. */
    private static final List<String> CLIENT_CONTROLLED =
            List.of(FORWARDED, "X-Forwarded-Prefix", "X-Forwarded-Port", "X-Forwarded-Ssl");

    @Override
    public ServerHttpRequest apply(ServerHttpRequest request) {
        HttpHeaders received = request.getHeaders();
        ServerHttpRequest edgeOwned = CLIENT_CONTROLLED.stream().anyMatch(received::containsHeader)
                ? request.mutate().headers(headers -> CLIENT_CONTROLLED.forEach(headers::remove)).build()
                : request;
        return super.apply(edgeOwned);
    }
}
