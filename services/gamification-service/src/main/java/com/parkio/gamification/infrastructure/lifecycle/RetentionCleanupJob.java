package com.parkio.gamification.infrastructure.lifecycle;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes published outbox rows and processed inbox rows past their retention. Each run deletes
 * in batches until a table has no expired rows left or its time budget is spent, so a backlog
 * drains within a few runs instead of one batch per run.
 */
@Component
@EnableScheduling
public class RetentionCleanupJob {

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

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void cleanup() {
        cleanupOutbox();
        cleanupInbox();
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
        while (true) {
            int deleted = jdbc.update(deleteSql, Timestamp.from(cutoff), batchSize);
            total += deleted;
            if (deleted < batchSize || System.nanoTime() - deadline >= 0) {
                return total;
            }
        }
    }
}
