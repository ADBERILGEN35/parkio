package com.parkio.user.infrastructure.lifecycle;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes trust-score history rows older than the retention period, by {@code occurred_at} (decision D-P1).
 * The rows are an audit trail of the projected score; nothing reads them back, and the score itself lives in
 * {@code user_trust_profiles}.
 *
 * <p>It ships in dry run: a run counts the rows it would delete, logs the number and exposes it as
 * {@code parkio_user_trust_history_retention_dry_run_candidates}, and deletes nothing. With dry run off a run
 * deletes at most {@code max-batches-per-run} batches of {@code batch-size} rows, each batch in its own
 * statement and transaction, so a stopped run loses nothing and the next run continues where it ended; a row
 * that is already gone is simply not selected again.
 */
@Component
public class TrustHistoryRetentionJob {

    static final String DRY_RUN_CANDIDATES = "parkio.user.trust_history_retention.dry_run_candidates";

    private static final Logger log = LoggerFactory.getLogger(TrustHistoryRetentionJob.class);

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final boolean enabled;
    private final boolean dryRun;
    private final Duration retention;
    private final int batchSize;
    private final int maxBatchesPerRun;
    private final AtomicLong dryRunCandidates = new AtomicLong();

    public TrustHistoryRetentionJob(
            JdbcTemplate jdbc,
            Clock clock,
            MeterRegistry registry,
            @Value("${parkio.user.trust-history-retention.enabled:true}") boolean enabled,
            @Value("${parkio.user.trust-history-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.user.trust-history-retention.retention:P365D}") Duration retention,
            @Value("${parkio.user.trust-history-retention.batch-size:1000}") int batchSize,
            @Value("${parkio.user.trust-history-retention.max-batches-per-run:50}") int maxBatchesPerRun) {
        if (retention.isNegative() || retention.isZero()) {
            throw new IllegalArgumentException("parkio.user.trust-history-retention.retention must be positive");
        }
        if (batchSize < 1 || maxBatchesPerRun < 1) {
            throw new IllegalArgumentException("trust-history retention batch-size and max-batches-per-run must be >= 1");
        }
        this.jdbc = jdbc;
        this.clock = clock;
        this.enabled = enabled;
        this.dryRun = dryRun;
        this.retention = retention;
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
        Gauge.builder(DRY_RUN_CANDIDATES, dryRunCandidates, AtomicLong::get)
                .description("Trust-score history rows the retention job would delete (dry run; 0 otherwise)")
                .register(registry);
    }

    @Scheduled(initialDelayString = "PT5M",
            fixedDelayString = "${parkio.user.trust-history-retention.fixed-delay:PT6H}")
    public void scheduledRun() {
        run();
    }

    /** One run; returns the rows deleted, or in dry run the rows that would be. */
    public long run() {
        if (!enabled) {
            dryRunCandidates.set(0);
            return 0;
        }
        Timestamp cutoff = Timestamp.from(clock.instant().minus(retention));
        if (dryRun) {
            Long candidates = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM user_trust_score_history WHERE occurred_at < ?", Long.class, cutoff);
            long count = candidates == null ? 0 : candidates;
            dryRunCandidates.set(count);
            log.info("trust-history retention dry run: {} rows older than {} would be deleted", count, retention);
            return count;
        }
        dryRunCandidates.set(0);
        long deleted = 0;
        for (int batch = 0; batch < maxBatchesPerRun; batch++) {
            int removed = jdbc.update("""
                    DELETE FROM user_trust_score_history WHERE id IN (
                        SELECT id FROM user_trust_score_history
                        WHERE occurred_at < ?
                        ORDER BY occurred_at
                        LIMIT ?
                    )
                    """, cutoff, batchSize);
            deleted += removed;
            if (removed < batchSize) {
                break;
            }
        }
        log.info("trust-history retention: deleted {} rows older than {}", deleted, retention);
        return deleted;
    }
}
