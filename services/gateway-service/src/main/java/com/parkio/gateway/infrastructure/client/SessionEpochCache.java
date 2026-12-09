package com.parkio.gateway.infrastructure.client;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.OptionalLong;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/**
 * Tiny in-memory TTL cache of resolved session epochs, keyed by {@code userId}. Keeps
 * the per-request access-token revocation check cheap without standing up Redis or
 * Caffeine for one short-lived value (ai-context/09 — don't overengineer).
 *
 * <p>Only resolved epochs are cached; "unavailable" is never cached, so a transient
 * auth-service outage is re-checked on the next request. The TTL is small (default 30s),
 * so a security event (logout-all, reuse detection, suspension) that bumps the epoch
 * takes effect within the window — this TTL is the access-token revocation lag. Cache
 * loss is safe — it is never the source of truth (ai-context/05).
 */
@Component
public class SessionEpochCache {

    /**
     * {@code decidesUpTo} is the newest token epoch the lookup behind this entry answered for:
     * the epoch itself, or a higher token epoch that the lookup refused.
     */
    private record Entry(long epoch, long decidesUpTo, Instant expiresAt) {
    }

    private final ConcurrentHashMap<String, Entry> entries = new ConcurrentHashMap<>();
    private final Clock clock;
    private final Duration ttl;

    public SessionEpochCache(Clock clock, SessionEpochProperties properties) {
        this.clock = clock;
        this.ttl = properties.getCacheTtl();
    }

    /**
     * Returns the cached epoch if it is present, unexpired and able to decide a token that
     * carries {@code tokenEpoch}; prunes the entry on expiry.
     *
     * <p>A token newer than the cached epoch was issued after that epoch was read (a password
     * change or logout-all followed by a new sign-in), so the entry is stale for it and only a
     * fresh lookup may decide it. The exception is a token epoch that the lookup behind this
     * entry already refused, which happens only when the epoch went backwards (a database
     * recovery): it stays refused from the cache, so such a token cannot cost a lookup per
     * request.
     */
    public OptionalLong get(String userId, long tokenEpoch) {
        Entry entry = entries.get(userId);
        if (entry == null) {
            return OptionalLong.empty();
        }
        if (!clock.instant().isBefore(entry.expiresAt())) {
            entries.remove(userId, entry);
            return OptionalLong.empty();
        }
        return tokenEpoch <= entry.decidesUpTo() ? OptionalLong.of(entry.epoch()) : OptionalLong.empty();
    }

    /** Stores the epoch a lookup returned for a request whose token carried {@code tokenEpoch}. */
    public void put(String userId, long epoch, long tokenEpoch) {
        entries.put(userId, new Entry(epoch, Math.max(epoch, tokenEpoch), clock.instant().plus(ttl)));
    }
}
