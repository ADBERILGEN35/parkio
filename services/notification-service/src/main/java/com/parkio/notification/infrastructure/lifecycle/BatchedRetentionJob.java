package com.parkio.notification.infrastructure.lifecycle;

import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * One deleting job of D-P1 (NOTIF-07): a period in configuration, batch-limited, restartable and idempotent. Each
 * batch is one short transaction and a run stops after {@code maxBatchesPerRun} batches, so a stopped or limited
 * run continues at the next one, and a row already gone is simply not found again. It starts in dry run: a run
 * counts what it would remove, logs the number in one line and exposes it as the job's
 * {@code ..._dry_run_candidates} gauge, and removes nothing until dry run is switched off. A run that removes sets
 * the gauge to 0, so it never shows a count from a mode no longer in force.
 */
abstract class BatchedRetentionJob {

    private final Logger log = LoggerFactory.getLogger(getClass());

    private final TransactionTemplate tx;
    private final Clock clock;
    private final String rows;
    private final RetentionSettings settings;
    private final int maxBatchesPerRun;
    private final AtomicLong dryRunCandidates = new AtomicLong();

    BatchedRetentionJob(String gauge, String rows, PlatformTransactionManager transactionManager, Clock clock,
                        MeterRegistry meterRegistry, RetentionSettings settings, int maxBatchesPerRun) {
        if (settings.retention().isNegative() || settings.retention().isZero()) {
            throw new IllegalArgumentException(rows + " retention must be positive, was " + settings.retention());
        }
        if (settings.batchSize() < 1 || maxBatchesPerRun < 1) {
            throw new IllegalArgumentException(rows + " retention batch size and max batches must be positive");
        }
        this.tx = new TransactionTemplate(transactionManager);
        this.clock = clock;
        this.rows = rows;
        this.settings = settings;
        this.maxBatchesPerRun = maxBatchesPerRun;
        Gauge.builder(gauge, dryRunCandidates, AtomicLong::get)
                .description("Rows (" + rows + ") a run would remove, counted in dry run: nothing removed")
                .register(meterRegistry);
    }

    /** The job's switches as bound, for the record and for tests. */
    public RetentionSettings settings() {
        return settings;
    }

    /** The number the last dry run reported (the gauge's value). */
    public long lastDryRunCandidates() {
        return dryRunCandidates.get();
    }

    /**
     * One run: nothing when switched off; in dry run a count; otherwise up to {@code maxBatchesPerRun} batches. A
     * retention below the job's {@link #retentionFloor()} removes nothing: the run logs an error and counts as in
     * dry run.
     */
    public long runIfEnabled() {
        if (!settings.enabled()) {
            return 0;
        }
        Instant now = clock.instant();
        Duration floor = retentionFloor();
        boolean belowFloor = settings.retention().compareTo(floor) < 0;
        if (belowFloor) {
            log.error("{} retention {} is below its floor {}: removing nothing in this run", rows,
                    settings.retention(), floor);
        }
        if (settings.dryRun() || belowFloor) {
            long candidates = countCandidates(now);
            dryRunCandidates.set(candidates);
            log.info("{} retention dry run: {} {} older than {} would be removed", rows, candidates, rows,
                    settings.retention());
            return candidates;
        }
        dryRunCandidates.set(0);
        long removed = 0;
        for (int batch = 0; batch < maxBatchesPerRun; batch++) {
            Integer count = tx.execute(status -> purgeBatch(now, settings.batchSize()));
            int n = count == null ? 0 : count;
            removed += n;
            if (n < settings.batchSize()) {
                break;
            }
        }
        log.info("{} retention removed {} {} older than {}", rows, removed, rows, settings.retention());
        return removed;
    }

    /** The shortest retention that removes anything; none by default. */
    protected Duration retentionFloor() {
        return Duration.ZERO;
    }

    /** The rows a run with dry run off would start removing at {@code now}. */
    protected abstract long countCandidates(Instant now);

    /** Removes at most {@code limit} of the oldest candidates at {@code now}; returns how many went. */
    protected abstract int purgeBatch(Instant now, int limit);

    protected Instant cutoff(Instant now) {
        return now.minus(settings.retention());
    }

    /** The switches of one deleting job (C18): enabled, dry run, retention and batch size. */
    public record RetentionSettings(boolean enabled, boolean dryRun, Duration retention, int batchSize) {
    }
}
