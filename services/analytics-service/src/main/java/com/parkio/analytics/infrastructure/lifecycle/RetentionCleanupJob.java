package com.parkio.analytics.infrastructure.lifecycle;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes published outbox rows, processed inbox rows and raw analytics events past their retention.
 * Each run deletes in batches until a table has no expired rows left or its time budget is spent, so a backlog
 * drains within a few runs instead of one batch per run. The deletes run on a thread of their own:
 * the scheduler has one thread, shared with the outbox relay, which must keep publishing meanwhile.
 *
 * <p>Raw analytics events are kept from the time they were stored, longer than any redelivery the
 * consumed topics allow, because their unique source event id is what still refuses a replayed event
 * once its inbox row is gone. Their purge starts in dry run: it only counts what it would delete, logs
 * the number and exposes it as a gauge, until dry run is switched off. A retention below
 * {@link #ANALYTICS_EVENTS_RETENTION_FLOOR} would let a redelivered event count twice, so with such a
 * value the job deletes nothing, logs an error and reports as in dry run.
 */
@Component
@EnableScheduling
public class RetentionCleanupJob implements DisposableBean {

    private static final Logger log = LoggerFactory.getLogger(RetentionCleanupJob.class);

    private static final String OUTBOX_DELETE = """
            DELETE FROM outbox_events WHERE id IN (
                SELECT id FROM outbox_events
                WHERE published = true AND created_at < ?
                ORDER BY created_at LIMIT ?
            )
            """;
    private static final String INBOX_DELETE = """
            DELETE FROM inbox_events WHERE id IN (
                SELECT id FROM inbox_events
                WHERE processed_at < ?
                ORDER BY processed_at LIMIT ?
            )
            """;
    private static final String ANALYTICS_EVENTS_DELETE = """
            DELETE FROM analytics_events WHERE id IN (
                SELECT id FROM analytics_events
                WHERE created_at < ?
                ORDER BY created_at LIMIT ?
            )
            """;
    private static final String ANALYTICS_EVENTS_COUNT =
            "SELECT count(*) FROM analytics_events WHERE created_at < ?";
    /** 30 days of inbox rows plus the redelivery window of the 30-day topics (a 7-day segment roll). */
    static final Duration ANALYTICS_EVENTS_RETENTION_FLOOR = Duration.ofDays(38);
    static final String DRY_RUN_CANDIDATES_GAUGE = "parkio.analytics.events.retention.dry.run.candidates";

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final boolean outboxEnabled;
    private final boolean inboxEnabled;
    private final Duration outboxRetention;
    private final Duration inboxRetention;
    private final int batchSize;
    private final Duration maxRunPerTable;
    private final boolean analyticsEventsEnabled;
    private final boolean analyticsEventsDryRun;
    private final Duration analyticsEventsRetention;
    private final int analyticsEventsBatchSize;
    private final AtomicLong dryRunCandidates = new AtomicLong();
    private static final long SHUTDOWN_WAIT_SECONDS = 5;

    private final AtomicBoolean running = new AtomicBoolean();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "retention-cleanup");
        thread.setDaemon(true);
        return thread;
    });

    /** Outbox and inbox only; the raw analytics events are left alone. */
    public RetentionCleanupJob(JdbcTemplate jdbc, Clock clock, boolean outboxEnabled, boolean inboxEnabled,
                               Duration outboxRetention, Duration inboxRetention, int batchSize,
                               Duration maxRunPerTable) {
        this(jdbc, clock, outboxEnabled, inboxEnabled, outboxRetention, inboxRetention, batchSize, maxRunPerTable,
                false, true, Duration.ofDays(45), 1000, new SimpleMeterRegistry());
    }

    @Autowired
    public RetentionCleanupJob(
            JdbcTemplate jdbc, Clock clock,
            @Value("${parkio.lifecycle.retention.outbox-enabled:true}") boolean outboxEnabled,
            @Value("${parkio.lifecycle.retention.inbox-enabled:true}") boolean inboxEnabled,
            @Value("${parkio.lifecycle.retention.outbox-retention:P7D}") Duration outboxRetention,
            @Value("${parkio.lifecycle.retention.inbox-retention:P30D}") Duration inboxRetention,
            @Value("${parkio.lifecycle.retention.batch-size:1000}") int batchSize,
            @Value("${parkio.lifecycle.retention.max-run-per-table:PT2M}") Duration maxRunPerTable,
            @Value("${parkio.lifecycle.retention.analytics-events-enabled:true}") boolean analyticsEventsEnabled,
            @Value("${parkio.lifecycle.retention.analytics-events-dry-run:true}") boolean analyticsEventsDryRun,
            @Value("${parkio.lifecycle.retention.analytics-events-retention:P45D}") Duration analyticsEventsRetention,
            @Value("${parkio.lifecycle.retention.analytics-events-batch-size:1000}") int analyticsEventsBatchSize,
            MeterRegistry registry) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.outboxEnabled = outboxEnabled;
        this.inboxEnabled = inboxEnabled;
        this.outboxRetention = outboxRetention;
        this.inboxRetention = inboxRetention;
        this.batchSize = batchSize;
        this.maxRunPerTable = maxRunPerTable;
        this.analyticsEventsEnabled = analyticsEventsEnabled;
        this.analyticsEventsDryRun = analyticsEventsDryRun;
        this.analyticsEventsRetention = analyticsEventsRetention;
        this.analyticsEventsBatchSize = analyticsEventsBatchSize;
        Gauge.builder(DRY_RUN_CANDIDATES_GAUGE, dryRunCandidates, AtomicLong::get)
                .description("Raw analytics events the retention job would delete, counted while it runs in dry run")
                .register(registry);
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void scheduledCleanup() {
        startCleanup();
    }

    /** Hands the run to the cleanup thread and returns at once; skipped while a run is still going. */
    boolean startCleanup() {
        if (!running.compareAndSet(false, true)) {
            return false;
        }
        try {
            worker.execute(() -> {
                try {
                    cleanup();
                    if (stopping()) {
                        log.info("Retention cleanup stopped for shutdown");
                    }
                } catch (RuntimeException e) {
                    if (stopping()) {
                        log.info("Retention cleanup stopped for shutdown: {}", e.getMessage());
                    } else {
                        log.error("Retention cleanup failed", e);
                    }
                } finally {
                    running.set(false);
                }
            });
            return true;
        } catch (RuntimeException e) {
            running.set(false);
            throw e;
        }
    }

    /** Interrupts a running drain, which stops after its current batch, and waits for it briefly. */
    @Override
    public void destroy() {
        worker.shutdownNow();
        try {
            if (!worker.awaitTermination(SHUTDOWN_WAIT_SECONDS, TimeUnit.SECONDS)) {
                log.warn("Retention cleanup did not stop within {} s", SHUTDOWN_WAIT_SECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    public void cleanup() {
        cleanupOutbox();
        if (!Thread.currentThread().isInterrupted()) {
            cleanupInbox();
        }
        if (!Thread.currentThread().isInterrupted()) {
            cleanupAnalyticsEvents();
        }
    }

    private boolean stopping() {
        return worker.isShutdown() || Thread.currentThread().isInterrupted();
    }

    public int cleanupOutbox() {
        if (!outboxEnabled) return 0;
        return drain(OUTBOX_DELETE, clock.instant().minus(outboxRetention), batchSize);
    }

    public int cleanupInbox() {
        if (!inboxEnabled) return 0;
        return drain(INBOX_DELETE, clock.instant().minus(inboxRetention), batchSize);
    }

    /**
     * Deletes raw analytics events stored before the retention cutoff, or in dry run only counts them.
     * A retention below the floor is treated as a dry run and logged as an error.
     * Returns the number deleted (always 0 in dry run).
     */
    public int cleanupAnalyticsEvents() {
        if (!analyticsEventsEnabled) {
            dryRunCandidates.set(0);
            return 0;
        }
        Instant cutoff = clock.instant().minus(analyticsEventsRetention);
        boolean belowFloor = analyticsEventsRetention.compareTo(ANALYTICS_EVENTS_RETENTION_FLOOR) < 0;
        if (belowFloor) {
            log.error("Analytics events retention {} is below the floor {}: deleting nothing in this run, "
                    + "because a redelivered event could then be counted twice", analyticsEventsRetention,
                    ANALYTICS_EVENTS_RETENTION_FLOOR);
        }
        if (analyticsEventsDryRun || belowFloor) {
            Long candidates = jdbc.queryForObject(ANALYTICS_EVENTS_COUNT, Long.class, Timestamp.from(cutoff));
            long count = candidates == null ? 0 : candidates;
            dryRunCandidates.set(count);
            log.info("Analytics events retention dry run: {} rows stored before {} would be deleted", count, cutoff);
            return 0;
        }
        dryRunCandidates.set(0);
        int deleted = drain(ANALYTICS_EVENTS_DELETE, cutoff, analyticsEventsBatchSize);
        log.info("Analytics events retention: deleted {} rows stored before {}", deleted, cutoff);
        return deleted;
    }

    long dryRunCandidates() {
        return dryRunCandidates.get();
    }

    /** Each batch is its own statement, so locks are short and finished batches stay deleted. */
    private int drain(String deleteSql, Instant cutoff, int batchSize) {
        long deadline = System.nanoTime() + maxRunPerTable.toNanos();
        int total = 0;
        while (!Thread.currentThread().isInterrupted()) {
            int deleted = jdbc.update(deleteSql, Timestamp.from(cutoff), batchSize);
            total += deleted;
            if (deleted < batchSize || System.nanoTime() - deadline >= 0) {
                return total;
            }
        }
        return total;
    }
}
