package com.parkio.gateway.infrastructure.client;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.stereotype.Component;

/**
 * Tiny in-memory TTL cache of resolved account statuses, keyed by {@code authUserId}.
 * Keeps the per-request status check cheap without standing up Redis or Caffeine for
 * one short-lived value (ai-context/09 — don't overengineer).
 *
 * <p>Only <em>resolved (found)</em> statuses are cached; "not found" and "unavailable"
 * are never cached, so a freshly-provisioned account becomes active immediately and a
 * transient outage is re-checked on the next request. The TTL is small (default 30s),
 * so a status change (e.g. suspension) takes effect within the window. Cache loss is
 * safe — it is never the source of truth (ai-context/05).
 */
@Component
public class UserStatusCache {

    private record Entry(String status, Instant expiresAt) {
    }

    private final ConcurrentHashMap<String, Entry> entries = new ConcurrentHashMap<>();
    private final Clock clock;
    private final Duration ttl;
    private final AtomicReference<Instant> nextSweep;

    public UserStatusCache(Clock clock, UserStatusProperties properties) {
        this.clock = clock;
        this.ttl = properties.getCacheTtl();
        this.nextSweep = new AtomicReference<>(clock.instant().plus(ttl));
    }

    /** Returns the cached status if present and unexpired; prunes it on expiry. */
    public Optional<String> get(String authUserId) {
        Entry entry = entries.get(authUserId);
        if (entry == null) {
            return Optional.empty();
        }
        if (!clock.instant().isBefore(entry.expiresAt())) {
            entries.remove(authUserId, entry);
            return Optional.empty();
        }
        return Optional.of(entry.status());
    }

    public void put(String authUserId, String status) {
        Instant now = clock.instant();
        entries.put(authUserId, new Entry(status, now.plus(ttl)));
        sweepIfDue(now);
    }

    /** Entries held now, expired ones included until the next sweep. */
    int size() {
        return entries.size();
    }

    /**
     * At most once per TTL, drops every expired entry, so the map holds the users seen within
     * about two TTLs instead of every user since the start. Removal is by value: an entry
     * refreshed meanwhile stays.
     */
    private void sweepIfDue(Instant now) {
        Instant due = nextSweep.get();
        if (now.isBefore(due) || !nextSweep.compareAndSet(due, now.plus(ttl))) {
            return;
        }
        entries.entrySet().removeIf(entry -> !now.isBefore(entry.getValue().expiresAt()));
    }
}
