package com.parkio.parking.application;

import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionBatch;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionPosition;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository.RetentionStatementTimedOutException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Objects;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

/**
 * Bounded municipal occupancy retention: delete raw snapshots older than the
 * configured window while always preserving the latest row per
 * {@code (facility_id, source_id)}.
 */
public class MunicipalOccupancyRetentionService {

    private static final Logger log = LoggerFactory.getLogger(MunicipalOccupancyRetentionService.class);

    public record Preview(Instant cutoff, long totalRows, long eligibleRows) {}

    public record Result(
            boolean executed,
            boolean skipped,
            String skipReason,
            Instant cutoff,
            int deletedRows,
            int batches,
            long durationMs) {}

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
    }

    private final MunicipalOccupancySnapshotRepository snapshots;
    private final Clock clock;
    private final Duration retention;
    private final int batchSize;
    private final int maxBatchesPerRun;
    private final boolean requireBackupGate;
    private final BackupGate backupGate;
    private final Metrics metrics;

    public MunicipalOccupancyRetentionService(
            MunicipalOccupancySnapshotRepository snapshots,
            Clock clock,
            Duration retention,
            int batchSize,
            int maxBatchesPerRun,
            boolean requireBackupGate,
            BackupGate backupGate,
            Metrics metrics) {
        this.snapshots = Objects.requireNonNull(snapshots);
        this.clock = Objects.requireNonNull(clock);
        this.retention = retention == null ? Duration.ofDays(7) : retention;
        this.batchSize = Math.max(1, batchSize);
        this.maxBatchesPerRun = Math.max(1, maxBatchesPerRun);
        this.requireBackupGate = requireBackupGate;
        this.backupGate = backupGate == null ? () -> null : backupGate;
        this.metrics = metrics == null ? NoopMetrics.INSTANCE : metrics;
    }

    /**
     * Counts the eligible snapshots: every snapshot older than the cutoff, two probes each. For an operator
     * dry run only; a cleanup run does not count first, so its cost stays bounded by its batches.
     */
    public Preview preview() {
        Instant cutoff = clock.instant().minus(retention);
        return new Preview(cutoff, snapshots.count(), snapshots.countExpiredExcludingLatest(cutoff));
    }

    public Result cleanup() {
        Instant started = clock.instant();
        if (requireBackupGate) {
            String deny = backupGate.denyReason();
            if (deny != null && !deny.isBlank()) {
                metrics.recordSkipped(deny);
                return new Result(false, true, deny, null, 0, 0, 0);
            }
        }
        Instant cutoff = started.minus(retention);
        int deleted = 0;
        int batches = 0;
        try {
            // Each batch continues where the previous one stopped, so the old rows a run keeps (the newest
            // of a facility whose feed stopped) are read once per run, not once per batch.
            RetentionPosition position = null;
            while (batches < maxBatchesPerRun) {
                RetentionBatch batch = snapshots.deleteExpiredExcludingLatest(cutoff, batchSize, position);
                deleted += batch.deleted();
                batches++;
                if (batch.next() == null) {
                    break;
                }
                position = batch.next();
            }
            long durationMs = Math.max(0, Duration.between(started, clock.instant()).toMillis());
            metrics.recordSuccess(deleted, durationMs, clock.instant());
            return new Result(true, false, null, cutoff, deleted, batches, durationMs);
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
