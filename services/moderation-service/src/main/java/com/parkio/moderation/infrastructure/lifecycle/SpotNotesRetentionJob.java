package com.parkio.moderation.infrastructure.lifecycle;

import com.parkio.moderation.application.AppealSettings;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes moderation's note of a spot's owner ({@code spot_owners}) once nothing needs it (owner decision D-P1):
 * the spot is gone (it ended while published, it failed its review, or staff rejected it) longer than the
 * retention period ago, no case about the spot or one of its photos still waits, every such case closed longer
 * than the retention period ago (and longer than the appeal window ago), and none has an open appeal. A spot with
 * none of those three times recorded (it ended before ends were recorded, or its end never arrived) counts as
 * gone {@code unended-spot-margin} after its owner was noted: a spot is visible for minutes, so one noted inside
 * the margin is still treated as visible. Cases, reports, appeals and decisions are never touched.
 *
 * <p>The recorded end of a spot ({@code spot_endings}) is never deleted: it names no one (D-P1 covers notes and
 * owner ids), and it keeps a spot that ended long ago refused as a report target (D-P6).
 *
 * <p>It ships in dry run: a run counts the owner notes it would delete, logs the number and exposes it as
 * {@code parkio_moderation_spot_notes_retention_dry_run_candidates}, and deletes nothing. With dry run off a run
 * deletes the owner notes of at most {@code max-batches-per-run} batches of {@code batch-size} spots, each batch
 * in its own statement and transaction, so a stopped run loses nothing and the next run continues where it
 * ended; a spot whose owner note is already gone is simply not selected again.
 *
 * <p>Without the owner note, a later report on the spot asks parking-service who owns it.
 */
@Component
public class SpotNotesRetentionJob {

    static final String DRY_RUN_CANDIDATES = "parkio.moderation.spot_notes_retention.dry_run_candidates";

    /**
     * The spots whose owner note can go. Parameters: the end cutoff, the cutoff for the owner note of a spot
     * with no recorded end, review failure or staff rejection (the end cutoff less the margin), then the case cutoff
     * twice (cases about the spot, cases about its photos). A case still holds the note while it waits, while it
     * closed after the case cutoff, or while it has an open appeal; an EXPIRED case has no resolution time, so its
     * last update counts.
     */
    static final String ELIGIBLE_SPOTS = """
            SELECT s.spot_id FROM (
                SELECT o.parking_spot_id AS spot_id, o.created_at AS noted_at, GREATEST(
                        (SELECT e.ended_at FROM spot_endings e WHERE e.parking_spot_id = o.parking_spot_id),
                        (SELECT f.failed_at FROM spot_review_failures f WHERE f.parking_spot_id = o.parking_spot_id),
                        (SELECT max(r.resolved_at) FROM moderation_cases r
                         WHERE r.target_type = 'PARKING_SPOT' AND r.target_id = o.parking_spot_id
                           AND r.status = 'RESOLVED' AND r.resolution_action IN ('REJECT', 'MARK_RISKY'))) AS gone_at
                FROM spot_owners o
            ) s
            WHERE (s.gone_at < ? OR (s.gone_at IS NULL AND s.noted_at < ?))
              AND NOT EXISTS (
                    SELECT 1 FROM moderation_cases c
                    WHERE c.target_type = 'PARKING_SPOT' AND c.target_id = s.spot_id
                      AND (c.status IN ('OPEN', 'IN_REVIEW') OR COALESCE(c.resolved_at, c.updated_at) >= ?
                           OR EXISTS (SELECT 1 FROM appeals a WHERE a.case_id = c.id AND a.status = 'OPEN')))
              AND NOT EXISTS (
                    SELECT 1 FROM media_spot_links l
                    JOIN moderation_cases c ON c.target_type = 'MEDIA' AND c.target_id = l.media_id
                    WHERE l.parking_spot_id = s.spot_id
                      AND (c.status IN ('OPEN', 'IN_REVIEW') OR COALESCE(c.resolved_at, c.updated_at) >= ?
                           OR EXISTS (SELECT 1 FROM appeals a WHERE a.case_id = c.id AND a.status = 'OPEN')))
            """;

    private static final String COUNT_CANDIDATES = "SELECT count(*) FROM (" + ELIGIBLE_SPOTS + ") eligible";

    private static final String DELETE_BATCH = "WITH picked AS (" + ELIGIBLE_SPOTS + """
                LIMIT ?
            )
            DELETE FROM spot_owners o USING picked p WHERE o.parking_spot_id = p.spot_id
            """;

    private static final Logger log = LoggerFactory.getLogger(SpotNotesRetentionJob.class);

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final AppealSettings appealSettings;
    private final boolean enabled;
    private final boolean dryRun;
    private final Duration retention;
    private final Duration unendedSpotMargin;
    private final int batchSize;
    private final int maxBatchesPerRun;
    private final AtomicLong dryRunCandidates = new AtomicLong();

    public SpotNotesRetentionJob(
            JdbcTemplate jdbc,
            Clock clock,
            MeterRegistry registry,
            AppealSettings appealSettings,
            @Value("${parkio.moderation.spot-notes-retention.enabled:true}") boolean enabled,
            @Value("${parkio.moderation.spot-notes-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.moderation.spot-notes-retention.retention:P90D}") Duration retention,
            @Value("${parkio.moderation.spot-notes-retention.unended-spot-margin:P1D}") Duration unendedSpotMargin,
            @Value("${parkio.moderation.spot-notes-retention.batch-size:1000}") int batchSize,
            @Value("${parkio.moderation.spot-notes-retention.max-batches-per-run:50}") int maxBatchesPerRun) {
        if (retention.isNegative() || retention.isZero()) {
            throw new IllegalArgumentException("parkio.moderation.spot-notes-retention.retention must be positive");
        }
        if (unendedSpotMargin.isNegative()) {
            throw new IllegalArgumentException(
                    "parkio.moderation.spot-notes-retention.unended-spot-margin must not be negative");
        }
        if (batchSize < 1 || maxBatchesPerRun < 1) {
            throw new IllegalArgumentException(
                    "spot-notes retention batch-size and max-batches-per-run must be at least 1");
        }
        this.jdbc = jdbc;
        this.clock = clock;
        this.appealSettings = appealSettings;
        this.enabled = enabled;
        this.dryRun = dryRun;
        this.retention = retention;
        this.unendedSpotMargin = unendedSpotMargin;
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
        Gauge.builder(DRY_RUN_CANDIDATES, dryRunCandidates, AtomicLong::get)
                .description("Spot owner notes the retention job would delete (dry run; 0 otherwise)")
                .register(registry);
    }

    @Scheduled(initialDelayString = "PT5M",
            fixedDelayString = "${parkio.moderation.spot-notes-retention.fixed-delay:PT6H}")
    public void scheduledRun() {
        run();
    }

    /** One run; returns the owner notes deleted, or in dry run the owner notes that would be. */
    public long run() {
        if (!enabled) {
            dryRunCandidates.set(0);
            return 0;
        }
        Instant now = clock.instant();
        Timestamp endCutoff = Timestamp.from(now.minus(retention));
        Timestamp unendedCutoff = Timestamp.from(now.minus(retention).minus(unendedSpotMargin));
        // A case closed inside the appeal window can still be appealed, even with a shorter retention.
        Duration caseAge = retention.compareTo(appealSettings.window()) >= 0 ? retention : appealSettings.window();
        Timestamp caseCutoff = Timestamp.from(now.minus(caseAge));
        if (dryRun) {
            Long counted = jdbc.queryForObject(COUNT_CANDIDATES, Long.class, endCutoff, unendedCutoff, caseCutoff,
                    caseCutoff);
            long notes = counted == null ? 0 : counted;
            dryRunCandidates.set(notes);
            log.info("spot-notes retention dry run: {} owner notes of spots gone longer than {} would be deleted",
                    notes, retention);
            return notes;
        }
        dryRunCandidates.set(0);
        long deleted = 0;
        for (int batch = 0; batch < maxBatchesPerRun; batch++) {
            // One owner note per spot (its key), so the rows deleted are the spots picked.
            int picked = jdbc.update(DELETE_BATCH, endCutoff, unendedCutoff, caseCutoff, caseCutoff, batchSize);
            deleted += picked;
            if (picked < batchSize) {
                break;
            }
        }
        log.info("spot-notes retention: deleted {} owner notes of spots gone longer than {}", deleted, retention);
        return deleted;
    }
}
