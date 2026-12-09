package com.parkio.media.application;

import java.time.Duration;
import java.time.Instant;

/**
 * Policy for generated media access URLs. {@code ttl} bounds how long a presigned
 * GET URL stays valid (configured via {@code parkio.media.access-url-ttl}, default
 * 5 minutes). Plain value type so the application layer stays free of Spring
 * configuration classes.
 *
 * <p>URLs are signed at the start of a window of a fifth of the ttl, so every request
 * for the same copy within that window gets the same URL and a browser cache can hit;
 * a URL handed out still has at least four fifths of the ttl left and never lives
 * longer than the ttl from its signing time.
 */
public record MediaAccessUrlPolicy(Duration ttl) {

    public MediaAccessUrlPolicy {
        if (ttl == null || ttl.isZero() || ttl.isNegative()) {
            throw new IllegalArgumentException("Access URL ttl must be positive");
        }
    }

    /** The signing time of URLs handed out at {@code now}: the start of its window. */
    public Instant signingTime(Instant now) {
        // Whole seconds: the signature carries its time to the second.
        long window = Math.max(1L, ttl.toSeconds() / 5);
        return Instant.ofEpochSecond(Math.floorDiv(now.getEpochSecond(), window) * window);
    }
}
