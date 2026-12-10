package com.parkio.gateway.infrastructure.security;

import com.parkio.gateway.infrastructure.client.UserStatusCache;
import com.parkio.gateway.infrastructure.client.UserStatusClient;
import com.parkio.gateway.infrastructure.client.UserStatusLookup;
import com.parkio.gateway.infrastructure.client.UserStatusUnavailableException;
import com.parkio.gateway.infrastructure.web.GatewayErrorResponseWriter;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Supplier;
import org.springframework.http.HttpHeaders;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ServerWebExchange;
import reactor.core.publisher.Mono;

/**
 * The live account-status decision, shared by {@link AccountStatusGlobalFilter} (routed
 * traffic) and {@link WaitlistAdminSecurityWebFilter} (local waitlist admin controllers)
 * so both enforce one contract: only {@code ACTIVE} passes, any other status is rejected with
 * {@code 403}, and an account without a profile (not created yet, or erased) or an
 * undeterminable status is refused with {@code 503}. Resolved statuses are briefly cached
 * ({@link UserStatusCache}). {@code onActive} is only subscribed for an active account.
 *
 * <p>An appeal session is the inverse case ({@link #verifyAppealSession}): it exists only for a
 * suspended account, so it passes only while the live status is {@code SUSPENDED}. Any other
 * status, or no profile, means the session no longer applies (restored, banned, erased) and is
 * answered {@code 401 TOKEN_REVOKED}, which sends the client back to sign-in.
 *
 * <p>Parallel requests of one user that miss the cache share one lookup.
 */
@Component
public class AccountStatusVerifier {

    private static final String ACTIVE = "ACTIVE";
    private static final String SUSPENDED = "SUSPENDED";
    private static final String SETUP_RETRY_AFTER_SECONDS = "2";

    private final UserStatusClient statusClient;
    private final UserStatusCache statusCache;
    private final GatewayErrorResponseWriter errorWriter;
    private final ConcurrentHashMap<String, Mono<UserStatusLookup>> inFlight = new ConcurrentHashMap<>();

    public AccountStatusVerifier(UserStatusClient statusClient,
                                 UserStatusCache statusCache,
                                 GatewayErrorResponseWriter errorWriter) {
        this.statusClient = statusClient;
        this.statusCache = statusCache;
        this.errorWriter = errorWriter;
    }

    public Mono<Void> verify(ServerWebExchange exchange, String authUserId, Supplier<Mono<Void>> onActive) {
        if (authUserId == null || authUserId.isBlank()) {
            // Should not happen on a protected route (authentication injects it first);
            // fail closed if it ever does.
            return reject(exchange);
        }

        Optional<String> cached = statusCache.get(authUserId);
        if (cached.isPresent()) {
            return decide(exchange, cached.get(), onActive);
        }

        return sharedLookup(authUserId)
                .flatMap(lookup -> {
                    if (lookup.found()) {
                        statusCache.put(authUserId, lookup.status());
                        return decide(exchange, lookup.status(), onActive);
                    }
                    // No profile yet: user-service creates it from the registration event, a moment
                    // after the account can sign in. Refused all the same, but as a temporary state
                    // the apps retry, not as a suspension, and not cached, so the next request sees
                    // the profile as soon as it exists. An erased account has no profile either, so
                    // its remaining tokens get the same answer until the session-epoch check
                    // refuses them.
                    exchange.getResponse().getHeaders().set(HttpHeaders.RETRY_AFTER, SETUP_RETRY_AFTER_SECONDS);
                    return errorWriter.write(exchange, HttpStatus.SERVICE_UNAVAILABLE, "ACCOUNT_SETUP_PENDING",
                            "Your account is being prepared. Please try again in a few seconds.");
                })
                .onErrorResume(UserStatusUnavailableException.class, ex ->
                        errorWriter.write(exchange, HttpStatus.SERVICE_UNAVAILABLE, "USER_STATUS_UNAVAILABLE",
                                "Account status could not be verified. Please try again."));
    }

    public Mono<Void> verifyAppealSession(ServerWebExchange exchange, String authUserId,
                                          Supplier<Mono<Void>> onSuspended) {
        if (authUserId == null || authUserId.isBlank()) {
            return revoked(exchange);
        }
        // Only a cached SUSPENDED is trusted here. Any other cached status is asked again: a person
        // suspended while signed in has ACTIVE cached from a moment ago and must reach the appeal at
        // once, not after the cache entry expires. The fresh answer replaces the entry. A restored
        // account whose SUSPENDED is still cached keeps the two appeal routes until the entry
        // expires (at most the cache TTL), the same lag as every other status change.
        Optional<String> cached = statusCache.get(authUserId);
        if (cached.isPresent() && SUSPENDED.equals(cached.get())) {
            return onSuspended.get();
        }
        return sharedLookup(authUserId)
                .flatMap(lookup -> {
                    if (!lookup.found()) {
                        return revoked(exchange);
                    }
                    statusCache.put(authUserId, lookup.status());
                    return decideAppealSession(exchange, lookup.status(), onSuspended);
                })
                .onErrorResume(UserStatusUnavailableException.class, ex ->
                        errorWriter.write(exchange, HttpStatus.SERVICE_UNAVAILABLE, "USER_STATUS_UNAVAILABLE",
                                "Account status could not be verified. Please try again."));
    }

    private Mono<UserStatusLookup> sharedLookup(String authUserId) {
        return inFlight.computeIfAbsent(authUserId, key -> {
            AtomicReference<Mono<UserStatusLookup>> self = new AtomicReference<>();
            Mono<UserStatusLookup> lookup = statusClient.fetchStatus(authUserId)
                    // Ended (answer, failure or cancel): the next miss asks again.
                    .doFinally(signal -> inFlight.remove(key, self.get()))
                    .cache();
            self.set(lookup);
            return lookup;
        });
    }

    private Mono<Void> decideAppealSession(ServerWebExchange exchange, String status,
                                           Supplier<Mono<Void>> onSuspended) {
        return SUSPENDED.equals(status) ? onSuspended.get() : revoked(exchange);
    }

    private Mono<Void> revoked(ServerWebExchange exchange) {
        // The same answer as a stale session epoch: the client signs in again.
        return errorWriter.write(exchange, HttpStatus.UNAUTHORIZED, "TOKEN_REVOKED",
                "Your session has been revoked. Please sign in again.");
    }

    private Mono<Void> decide(ServerWebExchange exchange, String status, Supplier<Mono<Void>> onActive) {
        return ACTIVE.equals(status) ? onActive.get() : reject(exchange);
    }

    private Mono<Void> reject(ServerWebExchange exchange) {
        // A single code for every status but ACTIVE (suspended, banned, or one this gateway does
        // not know) avoids leaking the account's exact moderation state.
        return errorWriter.write(exchange, HttpStatus.FORBIDDEN, "ACCOUNT_NOT_ACTIVE",
                "Your account is not active.");
    }
}
