package com.parkio.gateway.infrastructure.security;

import com.parkio.gateway.infrastructure.client.SessionEpochCache;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.SessionEpochUnavailableException;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import java.util.OptionalLong;
import java.util.function.Supplier;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * The session-epoch revocation decision, shared by {@link SessionEpochGlobalFilter}
 * (routed traffic) and {@link WaitlistAdminSecurityWebFilter} (local waitlist admin
 * controllers) so both enforce one contract: a stale epoch is rejected with {@code 401},
 * an epoch that cannot be resolved fails closed with {@code 503}, and resolved epochs are
 * briefly cached ({@link SessionEpochCache}). A token newer than the cached epoch is decided
 * by a fresh lookup, so a session started right after an epoch bump works at once.
 * {@code onValid} is only subscribed when the token's epoch is current.
 */
@Component
public class SessionEpochVerifier {

    private final SessionEpochClient epochClient;
    private final SessionEpochCache epochCache;
    private final GatewayErrorResponseWriter errorWriter;

    public SessionEpochVerifier(SessionEpochClient epochClient,
                                SessionEpochCache epochCache,
                                GatewayErrorResponseWriter errorWriter) {
        this.epochClient = epochClient;
        this.epochCache = epochCache;
        this.errorWriter = errorWriter;
    }

    public Mono<Void> verify(ServerWebExchange exchange, String userId, long tokenEpoch,
                             Supplier<Mono<Void>> onValid) {
        if (userId == null || userId.isBlank()) {
            // Should not happen on a protected route (authentication injects it first);
            // fail closed if it ever does.
            return reject(exchange);
        }

        // Empty also when the token is newer than the cached epoch: the cache is stale then,
        // not the token, and the lookup below decides.
        OptionalLong cached = epochCache.get(userId, tokenEpoch);
        if (cached.isPresent()) {
            return decide(exchange, tokenEpoch, cached.getAsLong(), onValid);
        }

        long generation = epochCache.generation(userId);
        return epochClient.fetchCurrentEpoch(userId)
                .switchIfEmpty(Mono.error(new SessionEpochUnavailableException("session epoch lookup was empty")))
                .flatMap(fetchedEpoch -> {
                    // Not the fetched value itself: a lookup that started later may have stored
                    // a newer epoch already, and then this answer is out of date.
                    long currentEpoch = epochCache.put(userId, fetchedEpoch, tokenEpoch, generation);
                    return decide(exchange, tokenEpoch, currentEpoch, onValid);
                })
                .onErrorResume(SessionEpochUnavailableException.class, ex ->
                        errorWriter.write(exchange, HttpStatus.SERVICE_UNAVAILABLE, "SESSION_EPOCH_UNAVAILABLE",
                                "Session validity could not be verified. Please try again."));
    }

    private Mono<Void> decide(ServerWebExchange exchange, long tokenEpoch, long currentEpoch,
                              Supplier<Mono<Void>> onValid) {
        // Both stale and future epochs are invalid. Equality is the only valid
        // authorization snapshot, including after a database recovery.
        return tokenEpoch != currentEpoch ? reject(exchange) : onValid.get();
    }

    private Mono<Void> reject(ServerWebExchange exchange) {
        // Generic 401 — the client only learns the token is no longer valid, not why.
        return errorWriter.write(exchange, HttpStatus.UNAUTHORIZED, "TOKEN_REVOKED",
                "Your session has been revoked. Please sign in again.");
    }
}
