package com.parkio.gateway.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

/**
 * The epoch cache returns a resolved value within its TTL and drops it afterwards, so a
 * security event takes effect within at most the TTL window (the revocation lag).
 */
class SessionEpochCacheTest {

    private static final String USER_ID = "u1";

    @Test
    void returnsCachedEpochWithinTtl() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 4L, 4L);

        clock.advance(Duration.ofSeconds(29));

        assertThat(cache.get(USER_ID, 4L).isPresent()).isTrue();
        assertThat(cache.get(USER_ID, 4L).getAsLong()).isEqualTo(4L);
    }

    @Test
    void expiresCachedEpochAfterTtl() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 4L, 4L);

        clock.advance(Duration.ofSeconds(30));

        assertThat(cache.get(USER_ID, 4L).isEmpty()).isTrue();
    }

    @Test
    void answersOlderTokensButIsStaleForANewerOne() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 4L, 4L);

        assertThat(cache.get(USER_ID, 3L).getAsLong()).isEqualTo(4L);
        assertThat(cache.get(USER_ID, 5L).isEmpty()).isTrue();
    }

    @Test
    void keepsAnsweringForATokenEpochItsLookupAlreadyRefused() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        // The lookup answered 4 to a request whose token carried 6: the epoch went backwards.
        cache.put(USER_ID, 4L, 6L);

        assertThat(cache.get(USER_ID, 6L).getAsLong()).isEqualTo(4L);
        assertThat(cache.get(USER_ID, 5L).getAsLong()).isEqualTo(4L);
        assertThat(cache.get(USER_ID, 7L).isEmpty()).isTrue();
    }

    /** Lookups can overlap an epoch bump, and the one that read the old epoch may answer last. */
    @Test
    void lateAnswerWithAnOlderEpochDoesNotReplaceANewerOne() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 5L, 5L);
        clock.advance(Duration.ofSeconds(10));

        cache.put(USER_ID, 4L, 4L);

        assertThat(cache.get(USER_ID, 4L).getAsLong()).isEqualTo(5L);
        // Nor does the late answer keep the entry alive: it still ends with its own TTL.
        clock.advance(Duration.ofSeconds(20));
        assertThat(cache.get(USER_ID, 5L).isEmpty()).isTrue();
    }

    /**
     * A late answer that was read for a token newer than the entry (after a database recovery):
     * the entry keeps its epoch, and that token stays refused from the cache.
     */
    @Test
    void lateAnswerWithAnOlderEpochStillSettlesTheNewerTokenItWasReadFor() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 5L, 5L);

        assertThat(cache.put(USER_ID, 4L, 6L)).isEqualTo(5L);

        assertThat(cache.get(USER_ID, 6L).getAsLong()).isEqualTo(5L);
    }

    @Test
    void keepsATokenEpochAlreadyRefusedWhenTheSameEpochIsReadAgain() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 4L, 6L);

        cache.put(USER_ID, 4L, 4L);

        assertThat(cache.get(USER_ID, 6L).isPresent()).isTrue();
    }

    /** After a database recovery the epoch is lower than the cached one; one TTL later it is taken up. */
    @Test
    void expiredEntryIsReplacedByALowerEpoch() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put(USER_ID, 9L, 9L);
        clock.advance(Duration.ofSeconds(30));

        cache.put(USER_ID, 7L, 7L);

        assertThat(cache.get(USER_ID, 7L).getAsLong()).isEqualTo(7L);
    }

    /** Users who stopped calling do not stay in the map until the gateway restarts. */
    @Test
    void expiredEntriesOfOtherUsersAreSweptOncePerTtl() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        SessionEpochCache cache = new SessionEpochCache(clock, properties(Duration.ofSeconds(30)));
        cache.put("gone-1", 1L, 1L);
        cache.put("gone-2", 1L, 1L);

        clock.advance(Duration.ofSeconds(31));
        cache.put(USER_ID, 4L, 4L);

        assertThat(cache.size()).isEqualTo(1);
        assertThat(cache.get(USER_ID, 4L).getAsLong()).isEqualTo(4L);
    }

    private static SessionEpochProperties properties(Duration ttl) {
        SessionEpochProperties properties = new SessionEpochProperties();
        properties.setCacheTtl(ttl);
        return properties;
    }

    /** Minimal advanceable clock for deterministic TTL assertions. */
    private static final class MutableClock extends Clock {
        private Instant now;

        private MutableClock(Instant start) {
            this.now = start;
        }

        void advance(Duration delta) {
            this.now = this.now.plus(delta);
        }

        @Override
        public Instant instant() {
            return now;
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    }
}
