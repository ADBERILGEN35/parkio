package com.parkio.gateway.infrastructure.security;

import com.parkio.gateway.infrastructure.client.SessionEpochCache;
import com.parkio.gateway.infrastructure.client.SessionEpochClient;
import com.parkio.gateway.infrastructure.client.SessionEpochUnavailableException;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import java.util.OptionalLong;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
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
 *
 * <p>Parallel requests of one session that miss the cache share one lookup (an app start sends
 * several calls at once). A lookup is shared only by tokens of the same epoch and within one
 * cache generation of that user: a request that starts after an eviction, or a session that
 * began after an epoch bump, never joins a lookup that may have read the epoch from before it.
 */
@Component
public class SessionEpochVerifier {

    private final SessionEpochClient epochClient;
    private final SessionEpochCache epochCache;
    private final GatewayErrorResponseWriter errorWriter;
    private final ConcurrentHashMap<String, Mono<Long>> inFlight = new ConcurrentHashMap<>();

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

        long readGeneration = epochCache.generation(userId);
        Mono<Long> lookup = sharedLookup(userId, readGeneration, tokenEpoch);
        long joinedGeneration = epochCache.generation(userId);
        if (joinedGeneration != readGeneration) {
            // Evicted between the read and the join: the joined lookup may have read the epoch from
            // before the change, so this request asks under the new generation instead. Lookups of
            // the old generation can no longer be joined at all.
            inFlight.remove(lookupKey(userId, readGeneration, tokenEpoch));
            lookup = sharedLookup(userId, joinedGeneration, tokenEpoch);
        }
        long generation = joinedGeneration;
        return lookup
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

    private Mono<Long> sharedLookup(String userId, long generation, long tokenEpoch) {
        return inFlight.computeIfAbsent(lookupKey(userId, generation, tokenEpoch), k -> {
            AtomicReference<Mono<Long>> self = new AtomicReference<>();
            Mono<Long> lookup = epochClient.fetchCurrentEpoch(userId)
                    .switchIfEmpty(Mono.error(new SessionEpochUnavailableException("session epoch lookup was empty")))
                    // Ended (answer, failure or cancel): the next miss asks again.
                    .doFinally(signal -> inFlight.remove(k, self.get()))
                    .cache();
            self.set(lookup);
            return lookup;
        });
    }

    private static String lookupKey(String userId, long generation, long tokenEpoch) {
        return userId + '#' + generation + '#' + tokenEpoch;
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
