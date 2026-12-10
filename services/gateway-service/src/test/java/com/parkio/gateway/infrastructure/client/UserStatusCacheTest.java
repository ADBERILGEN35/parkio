package com.parkio.gateway.infrastructure.client;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import org.junit.jupiter.api.Test;

class UserStatusCacheTest {

    /** Users who stopped calling do not stay in the map until the gateway restarts. */
    @Test
    void expiredEntriesOfOtherUsersAreSweptOncePerTtl() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        UserStatusProperties properties = new UserStatusProperties();
        properties.setCacheTtl(Duration.ofSeconds(30));
        UserStatusCache cache = new UserStatusCache(clock, properties);
        cache.put("gone-1", "ACTIVE");
        cache.put("gone-2", "SUSPENDED");

        clock.advance(Duration.ofSeconds(31));
        cache.put("u1", "ACTIVE");

        assertThat(cache.size()).isEqualTo(1);
        assertThat(cache.get("u1")).contains("ACTIVE");
    }

    @Test
    void anUnexpiredEntryIsKeptBySweeps() {
        MutableClock clock = new MutableClock(Instant.parse("2026-06-09T00:00:00Z"));
        UserStatusProperties properties = new UserStatusProperties();
        properties.setCacheTtl(Duration.ofSeconds(30));
        UserStatusCache cache = new UserStatusCache(clock, properties);
        clock.advance(Duration.ofSeconds(20));
        cache.put("recent", "ACTIVE");

        clock.advance(Duration.ofSeconds(11));
        cache.put("u1", "ACTIVE");

        assertThat(cache.get("recent")).contains("ACTIVE");
    }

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
