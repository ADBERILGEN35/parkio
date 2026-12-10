package com.parkio.aivalidation.infrastructure.lifecycle;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * Removes validation results older than {@code parkio.ai-validation.result-retention.retention}
 * (default 90 days), with their findings and vehicle-fit rows, in batches: each batch is one short
 * transaction, and a run stops after {@code max-batches-per-run}. Like every deleting job it starts in
 * dry run: it logs how many results it would remove and exposes the number as the gauge
 * {@code parkio_ai_validation_result_retention_dry_run_candidates}, and removes nothing until
 * {@code dry-run=false}. A removed result only means a later identical photo is checked again.
 */
@Component
public class ValidationResultRetentionJob {

    private static final Logger log = LoggerFactory.getLogger(ValidationResultRetentionJob.class);

    private final JdbcTemplate jdbc;
    private final TransactionTemplate tx;
    private final Clock clock;
    private final boolean enabled;
    private final boolean dryRun;
    private final AtomicLong dryRunCandidates = new AtomicLong();
    private final Duration retention;
    private final int batchSize;
    private final int maxBatchesPerRun;

    public ValidationResultRetentionJob(
            JdbcTemplate jdbc, PlatformTransactionManager transactionManager, Clock clock, MeterRegistry meterRegistry,
            @Value("${parkio.ai-validation.result-retention.enabled:true}") boolean enabled,
            @Value("${parkio.ai-validation.result-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.ai-validation.result-retention.retention:P90D}") Duration retention,
            @Value("${parkio.ai-validation.result-retention.batch-size:200}") int batchSize,
            @Value("${parkio.ai-validation.result-retention.max-batches-per-run:20}") int maxBatchesPerRun) {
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
        this.dryRun = dryRun;
        Gauge.builder("parkio.ai_validation.result_retention.dry_run_candidates", dryRunCandidates, AtomicLong::get)
                .description("Validation results older than the retention (dry run: nothing removed)")
                .register(meterRegistry);
        this.retention = retention;
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
    }

    /**
     * Called by {@link RetentionCleanupJob} on its schedule (the service's scheduled jobs share one
     * thread with the outbox relay; each batch here is one short statement group).
     */
    public void runIfEnabled() {
        if (!enabled) {
            return;
        }
        if (dryRun) {
            long candidates = countCandidates();
            dryRunCandidates.set(candidates);
            log.info("Validation-result retention dry run: {} results older than {} would be removed", candidates,
                    retention);
            return;
        }
        int removed = purge();
        log.info("Validation-result retention removed {} results older than {}", removed, retention);
    }

    /** Results older than the retention, the number a run with dry run off would start removing. */
    public long countCandidates() {
        Long count = jdbc.queryForObject("SELECT count(*) FROM ai_validation_results WHERE created_at < ?",
                Long.class, Timestamp.from(clock.instant().minus(retention)));
        return count == null ? 0 : count;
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
