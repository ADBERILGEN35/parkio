package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.springframework.jdbc.core.JdbcTemplate;

// A clean-up on the calling thread would block a test for ever; the limit turns that into a failure.
@Timeout(value = 30, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
class RetentionCleanupJobBindingTest {

    private static final Instant NOW = Instant.parse("2026-07-14T12:00:00Z");

    @Test
    void bindsBothTimestamptzCutoffsAsJdbcTimestamps() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate();
        RetentionCleanupJob job = new RetentionCleanupJob(
                jdbc, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 37, Duration.ofMinutes(2),
                false, Duration.ofDays(30));

        job.cleanup();

        assertThat(jdbc.invocations).hasSize(2);
        assertThat(jdbc.invocations.get(0).sql()).contains("published = true", "created_at < ?");
        assertThat(jdbc.invocations.get(0).arguments())
                .containsExactly(Timestamp.from(NOW.minus(Duration.ofDays(7))), 37);
        assertThat(jdbc.invocations.get(1).sql()).contains("processed_at < ?");
        assertThat(jdbc.invocations.get(1).arguments())
                .containsExactly(Timestamp.from(NOW.minus(Duration.ofDays(30))), 37);
    }

    @Test
    void oneRunDeletesTheWholeBacklogInBatches() {
        // 2,500 expired outbox rows and 1,000 expired inbox rows with a batch size of 1,000.
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(1000, 1000, 500, 1000, 0);
        RetentionCleanupJob job = new RetentionCleanupJob(
                jdbc, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 1000, Duration.ofMinutes(2),
                false, Duration.ofDays(30));

        assertThat(job.cleanupOutbox()).isEqualTo(2500);
        assertThat(job.cleanupInbox()).isEqualTo(1000);
        assertThat(jdbc.invocations).hasSize(5);
    }

    @Test
    void aSpentTimeBudgetStopsAfterTheCurrentBatch() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(10, 10, 10);
        RetentionCleanupJob job = new RetentionCleanupJob(
                jdbc, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 10, Duration.ZERO,
                false, Duration.ofDays(30));

        assertThat(job.cleanupOutbox()).isEqualTo(10);
        assertThat(jdbc.invocations).hasSize(1);
    }

    @Test
    void theScheduledRunReturnsAtOnceAndDoesNotOverlap() throws Exception {
        java.util.concurrent.CountDownLatch release = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.CountDownLatch started = new java.util.concurrent.CountDownLatch(1);
        JdbcTemplate blocking = new JdbcTemplate() {
            @Override
            public int update(String sql, Object... args) {
                started.countDown();
                try {
                    release.await();
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return 0;
            }
        };
        RetentionCleanupJob job = new RetentionCleanupJob(
                blocking, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 10, Duration.ofMinutes(2),
                false, Duration.ofDays(30));
        try {
            assertThat(job.startCleanup()).isTrue();
            assertThat(started.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            // The caller (the shared scheduler thread) is free while the deletes still run.
            assertThat(job.startCleanup()).isFalse();
        } finally {
            release.countDown();
            job.destroy();
        }
    }

    @Test
    void shutdownStopsARunningDrainAfterItsCurrentBatch() throws Exception {
        java.util.concurrent.CountDownLatch started = new java.util.concurrent.CountDownLatch(1);
        java.util.concurrent.atomic.AtomicInteger batches = new java.util.concurrent.atomic.AtomicInteger();
        JdbcTemplate fullBatches = new JdbcTemplate() {
            @Override
            public int update(String sql, Object... args) {
                batches.incrementAndGet();
                started.countDown();
                try {
                    Thread.sleep(60_000);
                } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                return 10; // always a full batch: only the interrupt can end the loop
            }
        };
        RetentionCleanupJob job = new RetentionCleanupJob(
                fullBatches, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 10, Duration.ofMinutes(2),
                false, Duration.ofDays(30));
        assertThat(job.startCleanup()).isTrue();
        assertThat(started.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

        long before = System.nanoTime();
        job.destroy();

        assertThat(Duration.ofNanos(System.nanoTime() - before)).isLessThan(Duration.ofSeconds(4));
        assertThat(batches.get()).isEqualTo(1);
    }

    private static final class CapturingJdbcTemplate extends JdbcTemplate {
        private final List<Invocation> invocations = new ArrayList<>();
        private final int[] deletedPerCall;

        CapturingJdbcTemplate(int... deletedPerCall) {
            this.deletedPerCall = deletedPerCall;
        }

        @Override
        public int update(String sql, Object... args) {
            int call = invocations.size();
            invocations.add(new Invocation(sql, args));
            return call < deletedPerCall.length ? deletedPerCall[call] : 0;
        }
    }

    private record Invocation(String sql, Object[] arguments) {
    }
}
