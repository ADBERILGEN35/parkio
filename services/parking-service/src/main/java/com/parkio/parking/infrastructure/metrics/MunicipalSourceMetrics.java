package com.parkio.parking.infrastructure.metrics;

import com.parkio.parking.application.MunicipalSourceHealthService;
import com.parkio.parking.externalsource.MunicipalFeedChange;
import com.parkio.parking.externalsource.MunicipalOccupancyFreshness;
import com.parkio.parking.externalsource.MunicipalSourceFailureCategory;
import com.parkio.parking.externalsource.MunicipalSourceIdentity;
import com.parkio.parking.externalsource.MunicipalSourceOperatingMode;
import com.parkio.parking.externalsource.MunicipalSourceOperationalState;
import com.parkio.parking.externalsource.MunicipalSyncResult;
import com.parkio.parking.externalsource.MunicipalSyncRunStatus;
import com.parkio.parking.infrastructure.anpark.AnparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.config.MunicipalSourceProperties;
import com.parkio.parking.infrastructure.ispark.IsparkMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.izum.IzumMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.kayseri.KayseriMunicipalParkingAdapter;
import com.parkio.parking.infrastructure.konya.KonyaMunicipalParkingAdapter;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import jakarta.annotation.PostConstruct;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Bounded-label municipal sync metrics. Labels are limited to source_key, source_mode,
 * status, outcome, error_category, and operational/freshness state — never facility IDs,
 * URLs, external IDs, exception text, run IDs, or correlation IDs.
 */
@Component
public class MunicipalSourceMetrics {
    private static final Logger log = LoggerFactory.getLogger(MunicipalSourceMetrics.class);
    private static final String IZUM = IzumMunicipalParkingAdapter.SOURCE_KEY;
    private static final String ISPARK = IsparkMunicipalParkingAdapter.SOURCE_KEY;
    private static final String OSM = MunicipalSourceIdentity.OSM;
    private static final String ANPARK = AnparkMunicipalParkingAdapter.SOURCE_KEY;
    private static final String KONYA = KonyaMunicipalParkingAdapter.SOURCE_KEY;
    private static final String KAYSERI = KayseriMunicipalParkingAdapter.SOURCE_KEY;

    private final MeterRegistry registry;
    private final MunicipalSourceHealthService healthService;
    private final MunicipalSourceProperties properties;

    private final SourceGaugeState izum = new SourceGaugeState();
    private final SourceGaugeState ispark = new SourceGaugeState();
    private final SourceGaugeState osm = new SourceGaugeState();
    private final SourceGaugeState anpark = new SourceGaugeState();
    private final SourceGaugeState konya = new SourceGaugeState();
    private final SourceGaugeState kayseri = new SourceGaugeState();

    public MunicipalSourceMetrics(
            MeterRegistry registry,
            MunicipalSourceHealthService healthService,
            MunicipalSourceProperties properties) {
        this.registry = registry;
        this.healthService = healthService;
        this.properties = properties;
    }

    @PostConstruct
    void registerGauges() {
        registerSourceGauges(IZUM, MunicipalSourceOperatingMode.SCHEDULED, izum);
        registerSourceGauges(ISPARK, MunicipalSourceOperatingMode.SCHEDULED, ispark);
        registerSourceGauges(OSM, MunicipalSourceOperatingMode.OPERATOR_IMPORTED, osm);
        registerSourceGauges(ANPARK, MunicipalSourceOperatingMode.SCHEDULED, anpark);
        registerSourceGauges(KONYA, MunicipalSourceOperatingMode.SCHEDULED, konya);
        registerSourceGauges(KAYSERI, MunicipalSourceOperatingMode.SCHEDULED, kayseri);
        registerUnchangedFeedGauges(IZUM, MunicipalSourceOperatingMode.SCHEDULED, izum,
                properties == null ? null : properties.getIzum().getUnchangedFeedAlertAfter());
        registerUnchangedFeedGauges(ISPARK, MunicipalSourceOperatingMode.SCHEDULED, ispark,
                properties == null ? null : properties.getIspark().getUnchangedFeedAlertAfter());
        refreshFromHistory();
    }

    private void registerSourceGauges(
            String sourceKey, MunicipalSourceOperatingMode defaultMode, SourceGaugeState state) {
        String mode = resolveModeLabel(sourceKey, defaultMode);
        // At 0 from the start: Prometheus sees no increase in a series that begins at 1, so the first
        // recovery after a start would raise no message.
        recoveries(sourceKey);
        Gauge.builder("parkio.municipal.source.consecutive_failures", state.consecutiveFailures, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        // Read against the clock: a stored number would stop growing when runs stop ending, which is
        // exactly when its age alerts are needed.
        Gauge.builder("parkio.municipal.source.seconds_since_success", state, this::secondsSinceSuccess)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.source.last_success_unixtime", state.lastSuccessEpochSeconds, AtomicLong::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.source.last_run_unixtime", state.lastRunEpochSeconds, AtomicLong::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.source.stale_running_operations", state.staleRunningOperations, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.source.failures_in_window", state.failuresInWindow, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.sync.active_links", state.lastActiveLinkCount, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        // CL-F22: consecutive runs whose feed was smaller than the active set, so reconciliation was
        // skipped and missing facilities stayed active. Kept in memory: a restart starts again at 0.
        Gauge.builder("parkio.municipal.sync.consecutive_incomplete_snapshots",
                        state.consecutiveIncompleteSnapshots, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        // The same runs without those whose whole gap is a recorded absence: what the İZUM alert reads.
        Gauge.builder("parkio.municipal.sync.consecutive_unexplained_snapshots",
                        state.consecutiveUnexplainedSnapshots, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.sync.known_absent_facilities",
                        state.knownAbsentFacilities, AtomicInteger::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        for (MunicipalSourceOperationalState operationalState : MunicipalSourceOperationalState.values()) {
            Gauge.builder("parkio.municipal.source.operational_state", state,
                            gauges -> gauges.operationalState.get() == operationalState ? 1.0 : 0.0)
                    .tag("source_key", sourceKey)
                    .tag("source_mode", mode)
                    .tag("state", operationalState.name())
                    .register(registry);
        }
        for (MunicipalOccupancyFreshness freshness : MunicipalOccupancyFreshness.values()) {
            Gauge.builder("parkio.municipal.source.occupancy_freshness", state,
                            gauges -> gauges.occupancyFreshness.get() == freshness ? 1.0 : 0.0)
                    .tag("source_key", sourceKey)
                    .tag("source_mode", mode)
                    .tag("state", freshness.name())
                    .register(registry);
        }
    }

    /**
     * CL-F22 (owner option C), operator-only: how long a feed without source timestamps has repeated its
     * previous run unchanged, and the configured alert threshold. Public freshness never depends on them.
     */
    private void registerUnchangedFeedGauges(
            String sourceKey, MunicipalSourceOperatingMode defaultMode, SourceGaugeState state, Duration threshold) {
        String mode = resolveModeLabel(sourceKey, defaultMode);
        state.unchangedFeedThresholdSeconds.set(threshold == null ? 0 : Math.max(0, threshold.toSeconds()));
        Gauge.builder("parkio.municipal.sync.unchanged_feed_seconds", state.unchangedFeedSeconds, AtomicLong::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
        Gauge.builder("parkio.municipal.sync.unchanged_feed_threshold_seconds",
                        state.unchangedFeedThresholdSeconds, AtomicLong::get)
                .tag("source_key", sourceKey)
                .tag("source_mode", mode)
                .register(registry);
    }

    /**
     * Turns the run's feed comparison into the unchanged-feed age. The age counts from the fetch time of
     * the run the streak started after; kept in memory, so after a restart it restarts from the previous
     * run. A changed feed resets it, and a run without a comparison (failed, or no occupancy) leaves it.
     */
    private void recordFeedChange(String sourceKey, SourceGaugeState state, MunicipalFeedChange change) {
        if (!change.unchanged()) {
            state.unchangedSince.set(null);
            state.unchangedFeedSeconds.set(0);
            state.unchangedThresholdLogged.set(false);
            return;
        }
        Instant since = state.unchangedSince.updateAndGet(
                current -> current != null ? current : change.previousRunFetchedAt());
        long seconds = Math.max(0, Duration.between(since, change.fetchedAt()).toSeconds());
        state.unchangedFeedSeconds.set(seconds);
        long threshold = state.unchangedFeedThresholdSeconds.get();
        if (threshold > 0 && seconds >= threshold && state.unchangedThresholdLogged.compareAndSet(false, true)) {
            log.warn("municipal_sync_feed_unchanged_threshold sourceKey={} unchangedSince={} unchangedSeconds={} "
                            + "thresholdSeconds={}",
                    sourceKey, since, seconds, threshold);
        }
    }

    private Counter recoveries(String sourceKey) {
        return registry.counter("parkio.municipal.source.recoveries",
                "source_key", sourceKey,
                "source_mode", resolveModeLabel(sourceKey, MunicipalSourceOperatingMode.SCHEDULED));
    }

    private String resolveModeLabel(String sourceKey, MunicipalSourceOperatingMode fallback) {
        try {
            return com.parkio.parking.application.MunicipalSourceOperatingModePolicy
                    .resolve(sourceKey, properties)
                    .name();
        } catch (RuntimeException ex) {
            return fallback.name();
        }
    }

    public void record(String sourceKey, MunicipalSyncResult result, Duration duration) {
        String error = result.errorCategory() == null ? "none" : result.errorCategory();
        registry.counter("parkio.municipal.sync.runs",
                        "source_key", sourceKey,
                        "status", result.status().name(),
                        "error_category", error)
                .increment();
        Timer.builder("parkio.municipal.sync.duration")
                .tag("source_key", sourceKey)
                .tag("status", result.status().name())
                .register(registry)
                .record(duration == null ? Duration.ZERO : duration);
        registry.counter("parkio.municipal.sync.records",
                        "source_key", sourceKey, "outcome", "received")
                .increment(result.recordsReceived());
        registry.counter("parkio.municipal.sync.records",
                        "source_key", sourceKey, "outcome", "accepted")
                .increment(result.recordsAccepted());
        registry.counter("parkio.municipal.sync.records",
                        "source_key", sourceKey, "outcome", "rejected")
                .increment(result.recordsRejected());
        registry.counter("parkio.municipal.sync.facilities",
                        "source_key", sourceKey, "outcome", "inserted")
                .increment(result.recordsInserted());
        registry.counter("parkio.municipal.sync.facilities",
                        "source_key", sourceKey, "outcome", "updated")
                .increment(result.recordsUpdated());
        registry.counter("parkio.municipal.sync.facilities",
                        "source_key", sourceKey, "outcome", "unchanged")
                .increment(result.recordsUnchanged());
        registry.counter("parkio.municipal.sync.occupancy",
                        "source_key", sourceKey, "outcome", "inserted")
                .increment(result.occupancyInserted());
        registry.counter("parkio.municipal.sync.facilities",
                        "source_key", sourceKey, "outcome", "deactivated")
                .increment(result.recordsDeactivated());
        registry.counter("parkio.municipal.sync.facilities",
                        "source_key", sourceKey, "outcome", "reactivated")
                .increment(result.recordsReactivated());
        SourceGaugeState syncState = stateFor(sourceKey);
        // A failed or skipped run carries no link count: the gauge keeps the last completed run's.
        if (syncState != null
                && (result.status() == MunicipalSyncRunStatus.SUCCESS
                        || result.status() == MunicipalSyncRunStatus.PARTIAL_SUCCESS)) {
            syncState.lastActiveLinkCount.set(result.activeLinkCount());
            syncState.knownAbsentFacilities.set(result.knownAbsentFacilities());
            if (result.incompleteSnapshotSkipped() && !result.onlyKnownAbsences()) {
                syncState.consecutiveUnexplainedSnapshots.incrementAndGet();
            } else {
                syncState.consecutiveUnexplainedSnapshots.set(0);
            }
        }
        if (result.incompleteSnapshotSkipped()) {
            registry.counter("parkio.municipal.sync.reconciliation_skipped",
                            "source_key", sourceKey, "reason", "incomplete_snapshot")
                    .increment();
            if (syncState != null) {
                syncState.consecutiveIncompleteSnapshots.incrementAndGet();
            }
        } else if (syncState != null
                && (result.status() == MunicipalSyncRunStatus.SUCCESS
                        || result.status() == MunicipalSyncRunStatus.PARTIAL_SUCCESS)) {
            // A completed run that did not skip ends the streak; a failed or skipped run says nothing.
            syncState.consecutiveIncompleteSnapshots.set(0);
        }
        if (syncState != null && result.feedChange() != null) {
            recordFeedChange(sourceKey, syncState, result.feedChange());
        }
        if (result.status() == MunicipalSyncRunStatus.FAILED
                && MunicipalSourceFailureCategory.isSchemaMismatchWire(error)) {
            registry.counter("parkio.municipal.sync.schema_mismatch",
                            "source_key", sourceKey)
                    .increment();
        }
        if (result.status() == MunicipalSyncRunStatus.FAILED) {
            registry.counter("parkio.municipal.sync.retries_exhausted",
                            "source_key", sourceKey,
                            "error_category", error)
                    .increment();
        }

        SourceGaugeState state = stateFor(sourceKey);
        if (state != null) {
            int prior = state.previousConsecutiveFailures.get();
            applySnapshot(state, snapshotFor(sourceKey));
            int current = state.consecutiveFailures.get();
            if ((result.status() == MunicipalSyncRunStatus.SUCCESS
                    || result.status() == MunicipalSyncRunStatus.PARTIAL_SUCCESS)
                    && prior > 0
                    && current == 0) {
                recoveries(sourceKey).increment();
            }
            state.previousConsecutiveFailures.set(current);
        }
    }

    public void refreshFromHistory() {
        applySnapshot(izum, healthService.izumSnapshot());
        izum.previousConsecutiveFailures.set(izum.consecutiveFailures.get());
        applySnapshot(ispark, isparkSnapshot());
        ispark.previousConsecutiveFailures.set(ispark.consecutiveFailures.get());
        applySnapshot(osm, osmSnapshot());
        osm.previousConsecutiveFailures.set(osm.consecutiveFailures.get());
        for (String sourceKey : List.of(ANPARK, KONYA, KAYSERI)) {
            SourceGaugeState state = stateFor(sourceKey);
            applySnapshot(state, snapshotFor(sourceKey));
            state.previousConsecutiveFailures.set(state.consecutiveFailures.get());
        }
    }

    /**
     * Refreshes the SLA gauges between runs. They otherwise change only when a run ends, so a source
     * whose job is gone or hangs would keep its last values.
     */
    public void refreshBetweenRuns() {
        for (String sourceKey : List.of(IZUM, ISPARK, OSM, ANPARK, KONYA, KAYSERI)) {
            try {
                applySnapshot(stateFor(sourceKey), snapshotFor(sourceKey));
            } catch (RuntimeException ex) {
                log.warn("municipal_source_gauge_refresh_failed sourceKey={} reason={}",
                        sourceKey, ex.getClass().getSimpleName());
            }
        }
    }

    /** Refresh OSM SLA gauges after operator import without requiring a MunicipalSyncResult. */
    public void refreshOsmFromHistory() {
        applySnapshot(osm, osmSnapshot());
        osm.previousConsecutiveFailures.set(osm.consecutiveFailures.get());
    }

    /** MUNI-SYNC-RESILIENCE-01: count of RUNNING rows selected for recovery in one pass. */
    public void recordStaleDetected(int count) {
        if (count <= 0) {
            return;
        }
        registry.counter("parkio.municipal.sync.stale.detected").increment(count);
    }

    /** One recovered orphan RUNNING → FAILED/stale_run_recovered (bounded source_key tag). */
    public void recordStaleRecovered(String sourceKey) {
        String key = sourceKey == null || sourceKey.isBlank() ? "unknown" : sourceKey;
        registry.counter("parkio.municipal.sync.stale.recovered",
                        "source_key", key,
                        "status", MunicipalSyncRunStatus.FAILED.name())
                .increment();
        // Refresh SLA gauges so stale_running_operations drops after recovery.
        SourceGaugeState state = stateFor(key);
        if (state != null) {
            applySnapshot(state, snapshotFor(key));
        }
    }

    public void recordStaleRecoveryFailed() {
        registry.counter("parkio.municipal.sync.stale.recovery_failed").increment();
    }

    private MunicipalSourceHealthService.Snapshot snapshotFor(String sourceKey) {
        if (IZUM.equals(sourceKey)) {
            return healthService.izumSnapshot();
        }
        if (ISPARK.equals(sourceKey)) {
            return isparkSnapshot();
        }
        if (OSM.equals(sourceKey)) {
            return osmSnapshot();
        }
        if (ANPARK.equals(sourceKey)) {
            return healthService.snapshot(ANPARK, properties.getAnpark().isEnabled(),
                    properties.getAnpark().isSchedulerEnabled());
        }
        if (KONYA.equals(sourceKey)) {
            return healthService.snapshot(KONYA, properties.getKonya().isEnabled(),
                    properties.getKonya().isSchedulerEnabled());
        }
        if (KAYSERI.equals(sourceKey)) {
            return healthService.snapshot(KAYSERI, properties.getKayseri().isEnabled(),
                    properties.getKayseri().isSchedulerEnabled());
        }
        return null;
    }

    private MunicipalSourceHealthService.Snapshot isparkSnapshot() {
        return healthService.snapshot(
                ISPARK,
                properties.getIspark().isEnabled(),
                properties.getIspark().isSchedulerEnabled());
    }

    private MunicipalSourceHealthService.Snapshot osmSnapshot() {
        boolean sourceEnabled = properties.getOsm().isImportEnabled()
                || properties.getOsm().isPublicationEnabled();
        return healthService.snapshot(
                OSM, sourceEnabled, properties.getOsm().isSchedulerEnabled());
    }

    private SourceGaugeState stateFor(String sourceKey) {
        if (IZUM.equals(sourceKey)) {
            return izum;
        }
        if (ISPARK.equals(sourceKey)) {
            return ispark;
        }
        if (OSM.equals(sourceKey)) {
            return osm;
        }
        if (ANPARK.equals(sourceKey)) {
            return anpark;
        }
        if (KONYA.equals(sourceKey)) {
            return konya;
        }
        if (KAYSERI.equals(sourceKey)) {
            return kayseri;
        }
        return null;
    }

    private void applySnapshot(SourceGaugeState state, MunicipalSourceHealthService.Snapshot snapshot) {
        if (snapshot == null) {
            return;
        }
        state.consecutiveFailures.set(snapshot.consecutiveFailures());
        state.successAge.set(
                new SuccessAge(snapshot.secondsSinceSuccess(), registry.config().clock().monotonicTime()));
        if (snapshot.evaluation().lastSuccessAt() != null) {
            state.lastSuccessEpochSeconds.set(snapshot.evaluation().lastSuccessAt().getEpochSecond());
        } else {
            state.lastSuccessEpochSeconds.set(-1);
        }
        if (snapshot.evaluation().lastRunAt() != null) {
            state.lastRunEpochSeconds.set(snapshot.evaluation().lastRunAt().getEpochSecond());
        } else {
            state.lastRunEpochSeconds.set(-1);
        }
        state.staleRunningOperations.set(snapshot.evaluation().staleRunningOperations());
        state.failuresInWindow.set(snapshot.evaluation().failuresInWindow());
        state.operationalState.set(snapshot.operationalState());
        state.occupancyFreshness.set(snapshot.occupancyFreshness());
    }

    /** The snapshot's age plus the time since the snapshot; a source that never succeeded (-1) has no age. */
    private double secondsSinceSuccess(SourceGaugeState state) {
        SuccessAge age = state.successAge.get();
        if (age.secondsAtSnapshot() < 0) {
            return age.secondsAtSnapshot();
        }
        long sinceSnapshot = registry.config().clock().monotonicTime() - age.snapshotNanos();
        return age.secondsAtSnapshot() + TimeUnit.NANOSECONDS.toSeconds(Math.max(0, sinceSnapshot));
    }

    private record SuccessAge(long secondsAtSnapshot, long snapshotNanos) {}

    private static final class SourceGaugeState {
        private final AtomicInteger consecutiveFailures = new AtomicInteger();
        private final AtomicReference<SuccessAge> successAge = new AtomicReference<>(new SuccessAge(-1, 0));
        private final AtomicLong lastSuccessEpochSeconds = new AtomicLong(-1);
        private final AtomicLong lastRunEpochSeconds = new AtomicLong(-1);
        private final AtomicInteger staleRunningOperations = new AtomicInteger();
        private final AtomicInteger failuresInWindow = new AtomicInteger();
        private final AtomicInteger lastActiveLinkCount = new AtomicInteger();
        private final AtomicInteger consecutiveIncompleteSnapshots = new AtomicInteger();
        private final AtomicInteger consecutiveUnexplainedSnapshots = new AtomicInteger();
        private final AtomicInteger knownAbsentFacilities = new AtomicInteger();
        private final AtomicReference<Instant> unchangedSince = new AtomicReference<>();
        private final AtomicLong unchangedFeedSeconds = new AtomicLong();
        private final AtomicLong unchangedFeedThresholdSeconds = new AtomicLong();
        private final AtomicBoolean unchangedThresholdLogged = new AtomicBoolean();
        private final AtomicReference<MunicipalSourceOperationalState> operationalState =
                new AtomicReference<>(MunicipalSourceOperationalState.UNKNOWN);
        private final AtomicReference<MunicipalOccupancyFreshness> occupancyFreshness =
                new AtomicReference<>(MunicipalOccupancyFreshness.UNAVAILABLE);
        private final AtomicInteger previousConsecutiveFailures = new AtomicInteger();
    }
}
