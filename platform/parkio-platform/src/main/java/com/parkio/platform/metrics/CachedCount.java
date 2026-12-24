package com.parkio.platform.metrics;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.function.LongSupplier;

/**
 * A count for a gauge, read from the database at most once per {@code ttl} however often it is
 * scraped. A failed read is not cached: the gauge reports it, and the next read queries again.
 */
public final class CachedCount {

    private final Clock clock;
    private final Duration ttl;
    private final LongSupplier read;
    private Instant readAt;
    private long last;

    public CachedCount(Clock clock, Duration ttl, LongSupplier read) {
        this.clock = clock;
        this.ttl = ttl;
        this.read = read;
    }

    public synchronized double get() {
        Instant now = clock.instant();
        if (readAt == null || !now.isBefore(readAt.plus(ttl))) {
            last = read.getAsLong();
            readAt = now;
        }
        return last;
    }
}
