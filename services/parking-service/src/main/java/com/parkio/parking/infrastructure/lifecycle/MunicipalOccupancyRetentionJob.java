package com.parkio.parking.infrastructure.lifecycle;

import com.parkio.parking.application.MunicipalOccupancyRetentionService;
import com.parkio.parking.application.MunicipalOccupancyRetentionService.Preview;
import com.parkio.parking.application.MunicipalOccupancyRetentionService.Result;
import com.parkio.parking.application.port.MunicipalOccupancySnapshotRepository;
import com.parkio.parking.infrastructure.config.MunicipalSyncSchedulingConfig;
import com.parkio.parking.infrastructure.metrics.MunicipalOccupancyRetentionMetrics;
import java.nio.file.Path;
import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicBoolean;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Fail-closed municipal occupancy retention scheduler. Default disabled.
 * When enabled, runs after the daily backup window (cron default 04:00 UTC), until nothing is left to
 * delete or for at most {@code max-run}.
 */
@Component
public class MunicipalOccupancyRetentionJob {

    private static final Logger log = LoggerFactory.getLogger(MunicipalOccupancyRetentionJob.class);

    private final boolean enabled;
    private final boolean runOnStartup;
    private final Duration maxRun;
    private final MunicipalOccupancyRetentionService service;
    private final AtomicBoolean running = new AtomicBoolean(false);

    public MunicipalOccupancyRetentionJob(
            MunicipalOccupancySnapshotRepository snapshots,
            Clock clock,
            MunicipalOccupancyRetentionMetrics metrics,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.enabled:false}") boolean enabled,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.run-on-startup:false}") boolean runOnStartup,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.retention:P7D}") Duration retention,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.batch-size:1000}") int batchSize,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.max-run:PT30M}") Duration maxRun,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.require-backup-gate:true}")
                    boolean requireBackupGate,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.backup-stamp-dir:/var/backups/parkio}")
                    String backupStampDir,
            @Value("${parkio.lifecycle.municipal-occupancy-retention.backup-max-age:PT36H}")
                    Duration backupMaxAge) {
        this.enabled = enabled;
        this.runOnStartup = runOnStartup;
        this.maxRun = maxRun;
        MunicipalOccupancyRetentionService.BackupGate gate = requireBackupGate
                ? new MunicipalOccupancyRetentionBackupGate(Path.of(backupStampDir), backupMaxAge, clock)
                : () -> null;
        this.service = new MunicipalOccupancyRetentionService(
                snapshots,
                clock,
                retention,
                batchSize,
                maxRun,
                requireBackupGate,
                gate,
                metrics);
    }

    /** Once after a start, on the job's own thread: a run of {@code max-run} must not hold up the start. */
    @Scheduled(initialDelay = 0, scheduler = MunicipalSyncSchedulingConfig.MUNICIPAL_RETENTION_SCHEDULER)
    public void runOnStartup() {
        if (enabled && runOnStartup) {
            runRetention("startup");
        }
    }

    @Scheduled(
            cron = "${parkio.lifecycle.municipal-occupancy-retention.cron:0 0 4 * * *}",
            scheduler = MunicipalSyncSchedulingConfig.MUNICIPAL_RETENTION_SCHEDULER)
    public void scheduledCleanup() {
        runRetention("cron");
    }

    /** Preview aggregates only — safe for dry-run / ops. */
    public Preview preview() {
        return service.preview();
    }

    /** Explicit one-shot for controlled production activation. */
    public Result runOnce() {
        return runRetention("manual");
    }

    private Result runRetention(String trigger) {
        if (!enabled) {
            log.debug("municipal occupancy retention skipped (disabled) trigger={}", trigger);
            return Result.skippedBecause("disabled");
        }
        if (!running.compareAndSet(false, true)) {
            log.warn("municipal occupancy retention skipped (overlap) trigger={}", trigger);
            return Result.skippedBecause("overlap");
        }
        try {
            // No preview here: counting the eligible snapshots reads all of them before the first delete.
            log.info("municipal occupancy retention start trigger={}", trigger);
            Result result = service.cleanup();
            if (result.skipped()) {
                log.warn(
                        "municipal occupancy retention skipped trigger={} reason={}",
                        trigger,
                        result.skipReason());
            } else if (!result.finished()) {
                log.warn(
                        "municipal occupancy retention stopped with rows left trigger={} cutoff={} deleted={}"
                                + " batches={} durationMs={} maxRun={} stoppedInSource={}",
                        trigger,
                        result.cutoff(),
                        result.deletedRows(),
                        result.batches(),
                        result.durationMs(),
                        maxRun,
                        result.stoppedInSource());
            } else {
                log.info(
                        "municipal occupancy retention done trigger={} cutoff={} deleted={} batches={} durationMs={}",
                        trigger,
                        result.cutoff(),
                        result.deletedRows(),
                        result.batches(),
                        result.durationMs());
            }
            return result;
        } catch (RuntimeException ex) {
            log.error("municipal occupancy retention failed trigger={}", trigger, ex);
            return Result.skippedBecause("error");
        } finally {
            running.set(false);
        }
    }
}
