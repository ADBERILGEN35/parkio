package com.parkio.aivalidation.infrastructure.lifecycle;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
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
 * Deletes published outbox rows and processed inbox rows past their retention. Each run deletes
 * in batches until a table has no expired rows left or its time budget is spent, so a backlog
 * drains within a few runs instead of one batch per run. The deletes run on a thread of their own:
 * the scheduler has one thread, shared with the outbox relay, which must keep publishing meanwhile.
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

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final boolean outboxEnabled;
    private final boolean inboxEnabled;
    private final Duration outboxRetention;
    private final Duration inboxRetention;
    private final int batchSize;
    private final Duration maxRunPerTable;
    private ValidationResultRetentionJob resultRetention;
    private static final long SHUTDOWN_WAIT_SECONDS = 5;

    private final AtomicBoolean running = new AtomicBoolean();
    private final ExecutorService worker = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "retention-cleanup");
        thread.setDaemon(true);
        return thread;
    });

    public RetentionCleanupJob(
            JdbcTemplate jdbc, Clock clock,
            @Value("${parkio.lifecycle.retention.outbox-enabled:true}") boolean outboxEnabled,
            @Value("${parkio.lifecycle.retention.inbox-enabled:true}") boolean inboxEnabled,
            @Value("${parkio.lifecycle.retention.outbox-retention:P7D}") Duration outboxRetention,
            @Value("${parkio.lifecycle.retention.inbox-retention:P30D}") Duration inboxRetention,
            @Value("${parkio.lifecycle.retention.batch-size:1000}") int batchSize,
            @Value("${parkio.lifecycle.retention.max-run-per-table:PT2M}") Duration maxRunPerTable) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.outboxEnabled = outboxEnabled;
        this.inboxEnabled = inboxEnabled;
        this.outboxRetention = outboxRetention;
        this.inboxRetention = inboxRetention;
        this.batchSize = batchSize;
        this.maxRunPerTable = maxRunPerTable;
    }

    /** Validation-result retention, run after the outbox and inbox clean-up (off unless enabled). */
    @Autowired(required = false)
    void setResultRetention(ValidationResultRetentionJob resultRetention) {
        this.resultRetention = resultRetention;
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
        if (resultRetention != null && !Thread.currentThread().isInterrupted()) {
            resultRetention.runIfEnabled();
        }
    }

    private boolean stopping() {
        return worker.isShutdown() || Thread.currentThread().isInterrupted();
    }

    public int cleanupOutbox() {
        if (!outboxEnabled) return 0;
        return drain(OUTBOX_DELETE, clock.instant().minus(outboxRetention));
    }

    public int cleanupInbox() {
        if (!inboxEnabled) return 0;
        return drain(INBOX_DELETE, clock.instant().minus(inboxRetention));
    }

    /** Each batch is its own statement, so locks are short and finished batches stay deleted. */
    private int drain(String deleteSql, Instant cutoff) {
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
