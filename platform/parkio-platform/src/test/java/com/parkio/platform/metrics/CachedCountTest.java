package com.parkio.platform.metrics;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class CachedCountTest {

    private Instant now = Instant.parse("2026-12-24T12:00:00Z");
    private final Clock clock = new Clock() {
        @Override
        public Instant instant() {
            return now;
        }

        @Override
        public ZoneOffset getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }
    };
    private final AtomicInteger reads = new AtomicInteger();

    @Test
    void theCountIsReadOnceUntilItIsAsOldAsItMayBe() {
        CachedCount count = new CachedCount(clock, Duration.ofSeconds(60), () -> 100 + reads.incrementAndGet());

        assertThat(count.get()).isEqualTo(101);
        now = now.plusSeconds(59);
        assertThat(count.get()).isEqualTo(101);
        now = now.plusSeconds(1);
        assertThat(count.get()).isEqualTo(102);
        assertThat(reads).hasValue(2);
    }

    @Test
    void aFailedReadIsReportedAndTriedAgain() {
        CachedCount count = new CachedCount(clock, Duration.ofSeconds(60), () -> {
            if (reads.incrementAndGet() == 1) {
                throw new IllegalStateException("database away");
            }
            return 7;
        });

        assertThatThrownBy(count::get).hasMessage("database away");
        assertThat(count.get()).isEqualTo(7);
    }
}
