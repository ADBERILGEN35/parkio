package com.parkio.parking.infrastructure.lifecycle;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Bounded retention cleanup for this service's outbox and inbox transport rows and, when enabled,
 * for the per-user location logs ({@code parking_spot_search_logs}, {@code parking_spot_view_logs};
 * CL-F17 / PRIV-002). Location-log cleanup is off by default: enabling it is a release decision,
 * because from the first enabled run on, production rows older than the retention period are
 * deleted. When enabled, each hourly tick drains up to
 * {@code location-log-max-batches-per-run} bounded batches of {@code batch-size} rows per
 * location-log table (CL-F17 sizing). The retention duration is validated at startup even
 * while the cleanup is disabled, so a bad value fails closed and loud. Default remains off.
 *
 * <p>The outbox and inbox purges likewise drain up to {@code max-batches-per-run} batches per tick:
 * one batch an hour fell behind any inflow above one batch an hour, and the tables grew without bound.
 *
 * <p>The claims of community spots ({@code parking_spot_claims}) go after {@link #SPOT_CLAIM_RETENTION}, always:
 * nothing reads an older one, and they say who took which spot when.
 */
@Component
@EnableScheduling
public class RetentionCleanupJob {

    private static final Logger log = LoggerFactory.getLogger(RetentionCleanupJob.class);

    /** Longer than the 24 hours the claim limits look back, and than any spot given back stays listed. */
    static final Duration SPOT_CLAIM_RETENTION = Duration.ofDays(2);

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final boolean outboxEnabled;
    private final boolean inboxEnabled;
    private final boolean locationLogsEnabled;
    private final Duration outboxRetention;
    private final Duration inboxRetention;
    private final Duration locationLogRetention;
    private final int batchSize;
    private final int locationLogMaxBatchesPerRun;
    private final int maxBatchesPerRun;

    @org.springframework.beans.factory.annotation.Autowired
    public RetentionCleanupJob(
            JdbcTemplate jdbc,
            Clock clock,
            @Value("${parkio.lifecycle.retention.outbox-enabled:true}") boolean outboxEnabled,
            @Value("${parkio.lifecycle.retention.inbox-enabled:true}") boolean inboxEnabled,
            @Value("${parkio.lifecycle.retention.location-logs-enabled:false}") boolean locationLogsEnabled,
            @Value("${parkio.lifecycle.retention.outbox-retention:P7D}") Duration outboxRetention,
            @Value("${parkio.lifecycle.retention.inbox-retention:P30D}") Duration inboxRetention,
            @Value("${parkio.lifecycle.retention.location-log-retention:P30D}") Duration locationLogRetention,
            @Value("${parkio.lifecycle.retention.batch-size:5000}") int batchSize,
            @Value("${parkio.lifecycle.retention.location-log-max-batches-per-run:20}") int locationLogMaxBatchesPerRun,
            @Value("${parkio.lifecycle.retention.max-batches-per-run:20}") int maxBatchesPerRun) {
        if (locationLogRetention == null || locationLogRetention.isZero() || locationLogRetention.isNegative()) {
            throw new IllegalArgumentException(
                    "parkio.lifecycle.retention.location-log-retention must be a positive duration");
        }
        if (locationLogMaxBatchesPerRun < 1) {
            throw new IllegalArgumentException(
                    "parkio.lifecycle.retention.location-log-max-batches-per-run must be >= 1");
        }
        if (maxBatchesPerRun < 1) {
            throw new IllegalArgumentException("parkio.lifecycle.retention.max-batches-per-run must be >= 1");
        }
        if (batchSize < 1) {
            // A batch of zero would delete nothing on every run while the tables keep growing.
            throw new IllegalArgumentException("parkio.lifecycle.retention.batch-size must be >= 1");
        }
        this.jdbc = jdbc;
        this.clock = clock;
        this.outboxEnabled = outboxEnabled;
        this.inboxEnabled = inboxEnabled;
        this.locationLogsEnabled = locationLogsEnabled;
        this.outboxRetention = outboxRetention;
        this.inboxRetention = inboxRetention;
        this.locationLogRetention = locationLogRetention;
        this.batchSize = batchSize;
        this.locationLogMaxBatchesPerRun = locationLogMaxBatchesPerRun;
        this.maxBatchesPerRun = maxBatchesPerRun;
    }

    /** Test/support constructor that keeps a single outbox and inbox batch per run (legacy callers). */
    public RetentionCleanupJob(
            JdbcTemplate jdbc,
            Clock clock,
            boolean outboxEnabled,
            boolean inboxEnabled,
            boolean locationLogsEnabled,
            Duration outboxRetention,
            Duration inboxRetention,
            Duration locationLogRetention,
            int batchSize,
            int locationLogMaxBatchesPerRun) {
        this(
                jdbc,
                clock,
                outboxEnabled,
                inboxEnabled,
                locationLogsEnabled,
                outboxRetention,
                inboxRetention,
                locationLogRetention,
                batchSize,
                locationLogMaxBatchesPerRun,
                1);
    }

    /** Test/support constructor that keeps a single location-log batch per run (legacy callers). */
    public RetentionCleanupJob(
            JdbcTemplate jdbc,
            Clock clock,
            boolean outboxEnabled,
            boolean inboxEnabled,
            boolean locationLogsEnabled,
            Duration outboxRetention,
            Duration inboxRetention,
            Duration locationLogRetention,
            int batchSize) {
        this(
                jdbc,
                clock,
                outboxEnabled,
                inboxEnabled,
                locationLogsEnabled,
                outboxRetention,
                inboxRetention,
                locationLogRetention,
                batchSize,
                1,
                1);
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void cleanup() {
        int outbox = cleanupOutboxBounded();
        int inbox = cleanupInboxBounded();
        int searchLogs = cleanupSearchLogsBounded();
        int viewLogs = cleanupViewLogsBounded();
        int spotClaims = drain(this::cleanupSpotClaims, maxBatchesPerRun);
        if (outbox + inbox + searchLogs + viewLogs + spotClaims > 0) {
            // Counts only: the operator can see that the cleanup is active and how fast a backlog drains.
            log.info(
                    "Retention cleanup deleted rows; outbox={}, inbox={}, searchLogs={}, viewLogs={}, spotClaims={}, batchSize={}, maxBatches={}, locationLogMaxBatches={}",
                    outbox, inbox, searchLogs, viewLogs, spotClaims, batchSize, maxBatchesPerRun,
                    locationLogMaxBatchesPerRun);
        }
    }

    /** Deletes up to {@link #maxBatchesPerRun} outbox batches in one scheduled tick, stopping at a short one. */
    public int cleanupOutboxBounded() {
        return drain(this::cleanupOutbox, maxBatchesPerRun);
    }

    /** Deletes up to {@link #maxBatchesPerRun} inbox batches in one scheduled tick, stopping at a short one. */
    public int cleanupInboxBounded() {
        return drain(this::cleanupInbox, maxBatchesPerRun);
    }

    private int drain(java.util.function.IntSupplier batch, int maxBatches) {
        int total = 0;
        for (int i = 0; i < maxBatches; i++) {
            int deleted = batch.getAsInt();
            total += deleted;
            if (deleted < batchSize) {
                break;
            }
        }
        return total;
    }

    /** Deletes up to {@link #locationLogMaxBatchesPerRun} search-log batches in one scheduled tick. */
    public int cleanupSearchLogsBounded() {
        return drain(this::cleanupSearchLogs, locationLogMaxBatchesPerRun);
    }

    /** Deletes up to {@link #locationLogMaxBatchesPerRun} view-log batches in one scheduled tick. */
    public int cleanupViewLogsBounded() {
        return drain(this::cleanupViewLogs, locationLogMaxBatchesPerRun);
    }

    public int cleanupOutbox() {
        if (!outboxEnabled) {
            return 0;
        }
        Instant cutoff = clock.instant().minus(outboxRetention);
        return jdbc.update("""
                DELETE FROM outbox_events
                WHERE id IN (
                    SELECT id FROM outbox_events
                    WHERE published = true AND created_at < ?
                    ORDER BY created_at
                    LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }

    public int cleanupInbox() {
        if (!inboxEnabled) {
            return 0;
        }
        Instant cutoff = clock.instant().minus(inboxRetention);
        return jdbc.update("""
                DELETE FROM inbox_events
                WHERE id IN (
                    SELECT id FROM inbox_events
                    WHERE processed_at < ?
                    ORDER BY processed_at
                    LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }

    /** Nearby-search logs (searcher id, coordinates, radius) older than the location-log retention. */
    public int cleanupSearchLogs() {
        if (!locationLogsEnabled) {
            return 0;
        }
        Instant cutoff = clock.instant().minus(locationLogRetention);
        return jdbc.update("""
                DELETE FROM parking_spot_search_logs
                WHERE id IN (
                    SELECT id FROM parking_spot_search_logs
                    WHERE created_at < ?
                    ORDER BY created_at
                    LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }

    /** Spot detail-view logs (viewer id, spot id) older than the location-log retention. */
    public int cleanupViewLogs() {
        if (!locationLogsEnabled) {
            return 0;
        }
        Instant cutoff = clock.instant().minus(locationLogRetention);
        return jdbc.update("""
                DELETE FROM parking_spot_view_logs
                WHERE id IN (
                    SELECT id FROM parking_spot_view_logs
                    WHERE created_at < ?
                    ORDER BY created_at
                    LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }

    /** Claims of community spots (claimer id, spot id) older than {@link #SPOT_CLAIM_RETENTION}. */
    public int cleanupSpotClaims() {
        Instant cutoff = clock.instant().minus(SPOT_CLAIM_RETENTION);
        return jdbc.update("""
                DELETE FROM parking_spot_claims
                WHERE id IN (
                    SELECT id FROM parking_spot_claims
                    WHERE claimed_at < ?
                    ORDER BY claimed_at
                    LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }
}
