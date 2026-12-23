package com.parkio.analytics.infrastructure.lifecycle;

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
                Duration.ofDays(7), Duration.ofDays(30), 37, Duration.ofMinutes(2));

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
                Duration.ofDays(7), Duration.ofDays(30), 1000, Duration.ofMinutes(2));

        assertThat(job.cleanupOutbox()).isEqualTo(2500);
        assertThat(job.cleanupInbox()).isEqualTo(1000);
        assertThat(jdbc.invocations).hasSize(5);
    }

    @Test
    void aSpentTimeBudgetStopsAfterTheCurrentBatch() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(10, 10, 10);
        RetentionCleanupJob job = new RetentionCleanupJob(
                jdbc, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), 10, Duration.ZERO);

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
                Duration.ofDays(7), Duration.ofDays(30), 10, Duration.ofMinutes(2));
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
                Duration.ofDays(7), Duration.ofDays(30), 10, Duration.ofMinutes(2));
        assertThat(job.startCleanup()).isTrue();
        assertThat(started.await(5, java.util.concurrent.TimeUnit.SECONDS)).isTrue();

        long before = System.nanoTime();
        job.destroy();

        assertThat(Duration.ofNanos(System.nanoTime() - before)).isLessThan(Duration.ofSeconds(4));
        assertThat(batches.get()).isEqualTo(1);
    }

    // --- raw analytics events -------------------------------------------------------------

    private RetentionCleanupJob analyticsEventsJob(JdbcTemplate jdbc, boolean enabled, boolean dryRun,
                                                   io.micrometer.core.instrument.MeterRegistry registry) {
        return analyticsEventsJob(jdbc, enabled, dryRun, Duration.ofDays(45), 1000, registry);
    }

    private RetentionCleanupJob analyticsEventsJob(JdbcTemplate jdbc, boolean enabled, boolean dryRun,
                                                   Duration retention, int batchSize,
                                                   io.micrometer.core.instrument.MeterRegistry registry) {
        // The shared outbox/inbox batch size (77) must not be the one the purge uses.
        return new RetentionCleanupJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC), false, false,
                Duration.ofDays(7), Duration.ofDays(30), 77, Duration.ofMinutes(2),
                enabled, dryRun, retention, batchSize, registry);
    }

    @Test
    void thePurgeUsesItsOwnConfiguredBatchSize() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(250, 3);
        RetentionCleanupJob job = analyticsEventsJob(jdbc, true, false, Duration.ofDays(45), 250,
                new io.micrometer.core.instrument.simple.SimpleMeterRegistry());

        assertThat(job.cleanupAnalyticsEvents()).isEqualTo(253);
        assertThat(jdbc.invocations).hasSize(2)
                .allSatisfy(call -> assertThat(call.arguments()[1]).isEqualTo(250));
    }

    @Test
    void aRetentionBelowTheFloorDeletesNothingLogsAnErrorAndReportsLikeADryRun() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(1000);
        jdbc.countAnswer = 12L;
        var registry = new io.micrometer.core.instrument.simple.SimpleMeterRegistry();
        RetentionCleanupJob job = analyticsEventsJob(jdbc, true, false,
                Duration.ofDays(38).minusSeconds(1), 1000, registry);
        ch.qos.logback.classic.Logger logger =
                (ch.qos.logback.classic.Logger) org.slf4j.LoggerFactory.getLogger(RetentionCleanupJob.class);
        var appender = new ch.qos.logback.core.read.ListAppender<ch.qos.logback.classic.spi.ILoggingEvent>();
        appender.start();
        logger.addAppender(appender);
        try {
            assertThat(job.cleanupAnalyticsEvents()).isZero();
        } finally {
            logger.detachAppender(appender);
        }

        assertThat(jdbc.invocations).isEmpty();
        assertThat(jdbc.queries).hasSize(1);
        assertThat(registry.get(RetentionCleanupJob.DRY_RUN_CANDIDATES_GAUGE).gauge().value()).isEqualTo(12.0);
        assertThat(appender.list)
                .filteredOn(event -> event.getLevel() == ch.qos.logback.classic.Level.ERROR)
                .singleElement()
                .satisfies(event -> assertThat(event.getFormattedMessage())
                        .contains("PT911H59M59S", "PT912H", "below the floor"));
    }

    @Test
    void aRetentionOfExactlyTheFloorDeletes() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(5);
        RetentionCleanupJob job = analyticsEventsJob(jdbc, true, false, Duration.ofDays(38), 1000,
                new io.micrometer.core.instrument.simple.SimpleMeterRegistry());

        assertThat(job.cleanupAnalyticsEvents()).isEqualTo(5);
        assertThat(jdbc.invocations).singleElement().satisfies(call ->
                assertThat(call.arguments()[0]).isEqualTo(Timestamp.from(NOW.minus(Duration.ofDays(38)))));
    }

    @Test
    void theDryRunCountsAndLogsWhatItWouldDeleteAndDeletesNothing() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate();
        jdbc.countAnswer = 4321L;
        var registry = new io.micrometer.core.instrument.simple.SimpleMeterRegistry();
        RetentionCleanupJob job = analyticsEventsJob(jdbc, true, true, registry);

        job.cleanup();

        assertThat(jdbc.invocations).isEmpty();
        assertThat(jdbc.queries).singleElement().satisfies(query -> {
            assertThat(query.sql()).contains("FROM analytics_events", "created_at < ?");
            assertThat(query.arguments()).containsExactly(Timestamp.from(NOW.minus(Duration.ofDays(45))));
        });
        assertThat(registry.get(RetentionCleanupJob.DRY_RUN_CANDIDATES_GAUGE).gauge().value()).isEqualTo(4321.0);
    }

    @Test
    void withoutDryRunTheOldRowsAreDeletedInBatchesOrderedByTheirStorageTime() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(1000, 1000, 7);
        var registry = new io.micrometer.core.instrument.simple.SimpleMeterRegistry();
        RetentionCleanupJob job = analyticsEventsJob(jdbc, true, false, registry);

        assertThat(job.cleanupAnalyticsEvents()).isEqualTo(2007);
        assertThat(jdbc.invocations).hasSize(3).allSatisfy(call -> {
            assertThat(call.sql()).contains("DELETE FROM analytics_events", "created_at < ?",
                    "ORDER BY created_at LIMIT ?");
            assertThat(call.arguments()).containsExactly(Timestamp.from(NOW.minus(Duration.ofDays(45))), 1000);
        });
        assertThat(jdbc.queries).isEmpty();
        assertThat(registry.get(RetentionCleanupJob.DRY_RUN_CANDIDATES_GAUGE).gauge().value()).isZero();
    }

    @Test
    void aDisabledAnalyticsEventsRetentionNeitherCountsNorDeletes() {
        CapturingJdbcTemplate jdbc = new CapturingJdbcTemplate(1000);
        RetentionCleanupJob job = analyticsEventsJob(jdbc, false, false,
                new io.micrometer.core.instrument.simple.SimpleMeterRegistry());

        job.cleanup();

        assertThat(jdbc.invocations).isEmpty();
        assertThat(jdbc.queries).isEmpty();
    }

    private static final class CapturingJdbcTemplate extends JdbcTemplate {
        private final List<Invocation> queries = new ArrayList<>();
        private Long countAnswer = 0L;

        @Override
        public <T> T queryForObject(String sql, Class<T> requiredType, Object... args) {
            queries.add(new Invocation(sql, args));
            return requiredType.cast(countAnswer);
        }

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
