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
     * {@code decidesUpTo} is the newest token epoch the lookups behind this entry answered for:
     * the epoch itself, or a higher token epoch that a lookup refused.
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

    /**
     * Stores the epoch a lookup returned for a request whose token carried {@code tokenEpoch}
     * and returns the epoch the cache holds afterwards.
     *
     * <p>Lookups can overlap an epoch bump and answer out of order, so an unexpired entry never
     * moves backwards: an older epoch that arrives late does not replace a newer one, which
     * would let the superseded session back in until the entry expires. A lookup ends within
     * its request timeout, far inside the TTL, so the newer entry is still there to compare
     * with. An expired entry is simply replaced, so a lower epoch after a database recovery
     * is taken up one TTL later.
     */
    public long put(String userId, long epoch, long tokenEpoch) {
        Instant now = clock.instant();
        Entry read = new Entry(epoch, Math.max(epoch, tokenEpoch), now.plus(ttl));
        return entries.merge(userId, read, (held, incoming) -> {
            if (!now.isBefore(held.expiresAt())) {
                return incoming;
            }
            long decidesUpTo = Math.max(held.decidesUpTo(), incoming.decidesUpTo());
            return incoming.epoch() < held.epoch()
                    ? new Entry(held.epoch(), decidesUpTo, held.expiresAt())
                    : new Entry(incoming.epoch(), decidesUpTo, incoming.expiresAt());
        }).epoch();
    }

    /**
     * Drops the user's entry once a call that changes the epoch has succeeded, so the next
     * request of every session of that user is decided by a fresh lookup instead of by the
     * epoch read before the change.
     *
     * <p>A lookup that read the old epoch before the change and answers after this call can
     * still store it; that needs a request of the same user in flight during the change, and
     * the entry then ends with the TTL as before.
     */
    public void evict(String userId) {
        entries.remove(userId);
    }
}
