package com.parkio.aivalidation.infrastructure.lifecycle;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Removes validation results older than {@code parkio.lifecycle.retention.results-retention}, with
 * their findings and vehicle-fit rows, in batches: each batch is one short transaction, and a run
 * stops after {@code results-max-batches-per-run}. Off by default: the period needs the owner's
 * (legal) confirmation. A removed result only means a later identical photo is checked again.
 */
@Component
public class ValidationResultRetentionJob {

    private static final Logger log = LoggerFactory.getLogger(ValidationResultRetentionJob.class);

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final boolean enabled;
    private final Duration retention;
    private final int batchSize;
    private final int maxBatchesPerRun;

    public ValidationResultRetentionJob(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, Clock clock,
            @Value("${parkio.lifecycle.retention.results-enabled:false}") boolean enabled,
            @Value("${parkio.lifecycle.retention.results-retention:P180D}") Duration retention,
            @Value("${parkio.lifecycle.retention.results-batch-size:200}") int batchSize,
            @Value("${parkio.lifecycle.retention.results-max-batches-per-run:20}") int maxBatchesPerRun) {
        if (retention.isNegative() || retention.isZero()) {
            throw new IllegalArgumentException("results-retention must be positive, was " + retention);
        }
        if (batchSize < 1 || maxBatchesPerRun < 1) {
            throw new IllegalArgumentException("results batch size and max batches must be positive");
        }
        this.jdbc = jdbc;
        this.tx = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.enabled = enabled;
        this.retention = retention;
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
    }

    /**
     * Called by {@link RetentionCleanupJob} on its schedule (the service's scheduled jobs share one
     * thread with the outbox relay; each batch here is one short statement group).
     */
    public void runIfEnabled() {
        if (enabled) {
            int removed = purge();
            if (removed > 0) {
                log.info("Removed {} validation results older than {}", removed, retention);
            }
        }
    }

    /** Removes up to {@code maxBatchesPerRun} batches of old results; returns how many results went. */
    public int purge() {
        Timestamp cutoff = Timestamp.from(clock.instant().minus(retention));
        int removed = 0;
        for (int batch = 0; batch < maxBatchesPerRun; batch++) {
            Integer count = tx.execute(status -> purgeBatch(cutoff));
            int n = count == null ? 0 : count;
            removed += n;
            if (n < batchSize) {
                break;
            }
        }
        return removed;
    }

    private int purgeBatch(Timestamp cutoff) {
        List<UUID> ids = jdbc.queryForList(
                "SELECT id FROM ai_validation_results WHERE created_at < ? ORDER BY created_at, id LIMIT ?",
                UUID.class, cutoff, batchSize);
        if (ids.isEmpty()) {
            return 0;
        }
        String in = String.join(",", Collections.nCopies(ids.size(), "?"));
        Object[] args = ids.toArray();
        jdbc.update("DELETE FROM ai_validation_findings WHERE validation_result_id IN (" + in + ")", args);
        jdbc.update("DELETE FROM vehicle_fit_estimates WHERE validation_result_id IN (" + in + ")", args);
        return jdbc.update("DELETE FROM ai_validation_results WHERE id IN (" + in + ")", args);
    }
}
