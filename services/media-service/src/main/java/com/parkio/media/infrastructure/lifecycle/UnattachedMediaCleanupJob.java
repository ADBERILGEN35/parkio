package com.parkio.media.infrastructure.lifecycle;

import com.parkio.media.application.UnattachedMediaCleanup;
import com.parkio.media.application.port.MediaOwnerFence;
import com.parkio.media.application.port.MediaStoragePort;
import com.parkio.media.application.port.SpotMediaUsage;
import com.parkio.media.application.port.UnattachedMediaStore;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.DisposableBean;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;

/**
 * Runs {@link UnattachedMediaCleanup} on a thread of its own (the scheduler's single thread is shared
 * with the outbox relay and must keep publishing), never two runs at once, and stops after the current
 * photo on shutdown. On by default in dry-run: it counts and logs the candidates and the photos
 * parking-service reports unused (gauges {@code parkio.media.unattached.candidates} and
 * {@code parkio_media_unattached_cleanup_dry_run_candidates}, and {@code
 * parkio_media_unattached_cleanup_usage_unknown} for rows parking-service gave no answer about) and
 * deletes nothing until
 * {@code parkio.media.unattached-cleanup.dry-run=false}.
 */
@Component
public class UnattachedMediaCleanupJob implements DisposableBean {

    private static final Logger log = LoggerFactory.getLogger(UnattachedMediaCleanupJob.class);
    private static final long SHUTDOWN_WAIT_SECONDS = 5;

    private final UnattachedMediaCleanup cleanup;
    private final boolean enabled;
    private final boolean dryRun;
    private final AtomicBoolean running = new AtomicBoolean();
    private final AtomicInteger lastCandidates = new AtomicInteger();
    private final AtomicInteger lastNotInUse = new AtomicInteger();
    private final AtomicInteger lastUsageUnknown = new AtomicInteger();
    private final Counter removed;
    private final Counter restored;
    private final Counter restoreConflicts;
    private final Counter unanswered;
    private final ExecutorService worker = Executors.newSingleThreadExecutor(task -> {
        Thread thread = new Thread(task, "unattached-media-cleanup");
        thread.setDaemon(true);
        return thread;
    });

    public UnattachedMediaCleanupJob(
            UnattachedMediaStore store, SpotMediaUsage usage, MediaOwnerFence ownerFence, MediaStoragePort storage,
            PlatformTransactionManager transactionManager, Clock clock, MeterRegistry meterRegistry,
            @Value("${parkio.media.unattached-cleanup.enabled:true}") boolean enabled,
            @Value("${parkio.media.unattached-cleanup.dry-run:true}") boolean dryRun,
            @Value("${parkio.media.unattached-cleanup.retention:P3D}") Duration retention,
            @Value("${parkio.media.unattached-cleanup.removal-grace:PT24H}") Duration removalGrace,
            @Value("${parkio.media.unattached-cleanup.batch-size:100}") int batchSize,
            @Value("${parkio.media.unattached-cleanup.max-batches-per-run:50}") int maxBatchesPerRun) {
        this.cleanup = new UnattachedMediaCleanup(store, usage, ownerFence, storage, transactionManager, clock,
                retention, removalGrace, batchSize, maxBatchesPerRun);
        this.enabled = enabled;
        this.dryRun = dryRun;
        Gauge.builder("parkio.media.unattached.candidates", lastCandidates, AtomicInteger::get)
                .description("Ready photos no spot is known to use, older than the retention (last run)")
                .register(meterRegistry);
        Gauge.builder("parkio.media.unattached_cleanup.dry_run_candidates", lastNotInUse, AtomicInteger::get)
                .description("Photos parking-service confirmed as used by no spot: what a run with dry run off"
                        + " would withdraw (last run with an answer; a run without one leaves it unchanged)")
                .register(meterRegistry);
        Gauge.builder("parkio.media.unattached_cleanup.usage_unknown", lastUsageUnknown, AtomicInteger::get)
                .description("Rows skipped in the last run because parking-service gave no clear answer")
                .register(meterRegistry);
        this.removed = Counter.builder("parkio.media.unattached.removed")
                .description("Unattached photos removed with every stored version").register(meterRegistry);
        this.restored = Counter.builder("parkio.media.unattached.restored")
                .description("Withdrawn photos made ready again because a spot uses them").register(meterRegistry);
        this.restoreConflicts = Counter.builder("parkio.media.unattached_cleanup.restore_conflicts")
                .description("Withdrawn photos a spot uses that stay deleted because the owner stored the same"
                        + " file again").register(meterRegistry);
        this.unanswered = Counter.builder("parkio.media.unattached.parking_unanswered")
                .description("Runs cut short because parking-service gave no clear answer").register(meterRegistry);
        log.info("Unattached photo clean-up enabled={} dryRun={} retention={} removalGrace={} batchSize={}", enabled,
                dryRun, retention, cleanup.removalGrace(), batchSize);
    }

    @Scheduled(initialDelayString = "${parkio.media.unattached-cleanup.initial-delay-ms:300000}",
            fixedDelayString = "${parkio.media.unattached-cleanup.fixed-delay-ms:3600000}")
    public void scheduledRun() {
        if (enabled) {
            start();
        }
    }

    /** Hands a run to the clean-up thread and returns at once; false while a run is still going. */
    boolean start() {
        if (!running.compareAndSet(false, true)) {
            return false;
        }
        try {
            worker.execute(() -> {
                try {
                    runOnce();
                } catch (RuntimeException e) {
                    log.error("Unattached photo clean-up failed", e);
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

    UnattachedMediaCleanup.Report runOnce() {
        UnattachedMediaCleanup.Report report = cleanup.run(dryRun);
        lastCandidates.set(report.candidates());
        lastUsageUnknown.set(report.usageUnknown());
        if (!report.parkingUnanswered()) {
            // A run without a clear answer would read as "nothing to delete": keep the last real number.
            lastNotInUse.set(report.notInUse());
        }
        removed.increment(report.removed());
        restored.increment(report.restored());
        restoreConflicts.increment(report.restoreConflicts());
        if (report.parkingUnanswered()) {
            unanswered.increment();
        }
        return report;
    }

    @Override
    public void destroy() {
        worker.shutdownNow();
        try {
            if (!worker.awaitTermination(SHUTDOWN_WAIT_SECONDS, TimeUnit.SECONDS)) {
                log.warn("Unattached photo clean-up did not stop within {} s", SHUTDOWN_WAIT_SECONDS);
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }
}
