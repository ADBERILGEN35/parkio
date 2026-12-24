package com.parkio.parking.application;

import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionBatch;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionPosition;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionStatementTimedOutException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Municipal occupancy retention: deletes raw snapshots older than the configured window while always
 * preserving the latest row per {@code (facility_id, source_id)}. A run goes on batch after batch until no
 * expired snapshot is left or its time limit ends it.
 */
public class MunicipalOccupancyRetentionService {

    private static final Logger log = LoggerFactory.getLogger(MunicipalOccupancyRetentionService.class);

    public record Preview(Instant cutoff, long totalRows, long eligibleRows) {}

    /**
     * {@code stoppedInSource}: the source the time limit ended the run in, with rows left for the next run;
     * null when nothing was left.
     */
    public record Result(
            boolean executed,
            boolean skipped,
            String skipReason,
            Instant cutoff,
            int deletedRows,
            int batches,
            long durationMs,
            UUID stoppedInSource) {

        public static Result skippedBecause(String reason) {
            return new Result(false, true, reason, null, 0, 0, 0, null);
        }

        public boolean finished() {
            return executed && stoppedInSource == null;
        }
    }

    public interface BackupGate {
        /** @return empty when backup health is acceptable; otherwise a skip reason */
        String denyReason();
    }

    public interface Metrics {
        void recordSuccess(int deletedRows, long durationMs, Instant successAt);

        void recordFailure();

        void recordSkipped(String reason);

        /** A batch was cut off by the statement timeout; the run ends as a failure. */
        default void recordBatchTimeout() {}

        /** The time limit ended the run with expired rows left: neither a success nor a failure. */
        default void recordStoppedWithRowsLeft(int deletedRows, long durationMs) {}
    }

    private final MunicipalOccupancySnapshotRepository snapshots;
    private final Clock clock;
    private final Duration retention;
    private final int batchSize;
    private final Duration maxRun;
    private final boolean requireBackupGate;
    private final BackupGate backupGate;
    private final Metrics metrics;
    /** Where the time limit ended the last run; null after a run that finished, and after a restart. */
    private volatile UUID stoppedInSource;

    public MunicipalOccupancyRetentionService(
            MunicipalOccupancySnapshotRepository snapshots,
            Clock clock,
            Duration retention,
            int batchSize,
            Duration maxRun,
            boolean requireBackupGate,
            BackupGate backupGate,
            Metrics metrics) {
        this.snapshots = Objects.requireNonNull(snapshots);
        this.clock = Objects.requireNonNull(clock);
        this.retention = retention == null ? Duration.ofDays(7) : retention;
        this.batchSize = Math.max(1, batchSize);
        this.maxRun = Objects.requireNonNull(maxRun);
        this.requireBackupGate = requireBackupGate;
        this.backupGate = backupGate == null ? () -> null : backupGate;
        this.metrics = metrics == null ? NoopMetrics.INSTANCE : metrics;
    }

    /**
     * Counts the eligible snapshots: every snapshot older than the cutoff, two probes each. For an operator
     * dry run only; a cleanup run does not count first, so its cost is that of its batches.
     */
    public Preview preview() {
        Instant cutoff = clock.instant().minus(retention);
        return new Preview(cutoff, snapshots.count(), snapshots.countExpiredExcludingLatest(cutoff));
    }

    /**
     * Deletes until nothing is left, at most one batch past the time limit. A run that the limit ended did
     * not reach the sources behind the one it was in, so the next run starts behind it and comes to the
     * sources in front last: a source with a backlog of many nights does not keep the others from their turn.
     */
    public Result cleanup() {
        Instant started = clock.instant();
        if (requireBackupGate) {
            String deny = backupGate.denyReason();
            if (deny != null && !deny.isBlank()) {
                metrics.recordSkipped(deny);
                return Result.skippedBecause(deny);
            }
        }
        Instant cutoff = started.minus(retention);
        int deleted = 0;
        int batches = 0;
        try {
            Instant deadline = started.plus(maxRun);
            // From its cutoff on, a source has nothing to delete: the first batch goes on with the one behind it.
            RetentionPosition position =
                    stoppedInSource == null ? null : new RetentionPosition(stoppedInSource, cutoff);
            boolean fromTheFirstSource = position == null;
            while (true) {
                // Each batch continues where the previous one stopped, so the old rows a run keeps (the newest
                // of a facility whose feed stopped) are not read again by every batch.
                RetentionBatch batch = snapshots.deleteExpiredExcludingLatest(cutoff, batchSize, position);
                deleted += batch.deleted();
                batches++;
                position = batch.next();
                if (position == null) {
                    if (fromTheFirstSource) {
                        break;
                    }
                    fromTheFirstSource = true;
                } else if (!clock.instant().isBefore(deadline)) {
                    break;
                }
            }
            stoppedInSource = position == null ? null : position.sourceId();
            Instant ended = clock.instant();
            long durationMs = Math.max(0, Duration.between(started, ended).toMillis());
            if (stoppedInSource == null) {
                metrics.recordSuccess(deleted, durationMs, ended);
            } else {
                metrics.recordStoppedWithRowsLeft(deleted, durationMs);
            }
            return new Result(true, false, null, cutoff, deleted, batches, durationMs, stoppedInSource);
        } catch (RetentionStatementTimedOutException ex) {
            log.warn("municipal_occupancy_retention_batch_timed_out batch={} deletedBefore={} cutoff={}",
                    batches + 1, deleted, cutoff);
            metrics.recordBatchTimeout();
            metrics.recordFailure();
            throw ex;
        } catch (RuntimeException ex) {
            metrics.recordFailure();
            throw ex;
        }
    }

    private enum NoopMetrics implements Metrics {
        INSTANCE;

        @Override
        public void recordSuccess(int deletedRows, long durationMs, Instant successAt) {}

        @Override
        public void recordFailure() {}

        @Override
        public void recordSkipped(String reason) {}
    }
}
