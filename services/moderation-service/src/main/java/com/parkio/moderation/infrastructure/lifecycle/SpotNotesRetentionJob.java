package com.parkio.moderation.infrastructure.lifecycle;

import com.parkio.moderation.application.AppealSettings;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Deletes moderation's notes about a spot, its recorded end ({@code spot_endings}) and its owner
 * ({@code spot_owners}), once nothing needs them (owner decision D-P1): the spot is gone (it ended while
 * published, it failed its review, or staff rejected it) longer than the retention period ago, no case about
 * the spot or one of its photos still waits, every such case closed longer than the retention period ago (and
 * longer than the appeal window ago), and none has an open appeal. A spot that is still visible has no recorded
 * end, so its notes stay whatever their age. Cases, reports, appeals and decisions are never touched.
 *
 * <p>It ships in dry run: a run counts the rows it would delete, logs the number and exposes it as
 * {@code parkio_moderation_spot_notes_retention_dry_run_candidates}, and deletes nothing. With dry run off a run
 * deletes the notes of at most {@code max-batches-per-run} batches of {@code batch-size} spots, each batch in
 * its own statement and transaction, so a stopped run loses nothing and the next run continues where it ended;
 * a spot whose notes are already gone is simply not selected again.
 *
 * <p>Without the notes, a later report on the spot is checked as a report on a spot moderation knows nothing
 * about: parking-service is asked about its owner, and its end no longer limits reports.
 */
@Component
public class SpotNotesRetentionJob {

    static final String DRY_RUN_CANDIDATES = "parkio.moderation.spot_notes_retention.dry_run_candidates";

    /**
     * The spots whose notes can go. Parameters: the end cutoff, then the case cutoff twice (cases about the spot,
     * cases about its photos). A case still holds the notes while it waits, while it closed after the case
     * cutoff, or while it has an open appeal; an EXPIRED case has no resolution time, so its last update counts.
     */
    static final String ELIGIBLE_SPOTS = """
            SELECT s.spot_id FROM (
                SELECT parking_spot_id AS spot_id FROM spot_endings
                UNION
                SELECT parking_spot_id FROM spot_owners
            ) s
            WHERE GREATEST(
                    (SELECT e.ended_at FROM spot_endings e WHERE e.parking_spot_id = s.spot_id),
                    (SELECT f.failed_at FROM spot_review_failures f WHERE f.parking_spot_id = s.spot_id),
                    (SELECT max(r.resolved_at) FROM moderation_cases r
                     WHERE r.target_type = 'PARKING_SPOT' AND r.target_id = s.spot_id AND r.status = 'RESOLVED'
                       AND r.resolution_action IN ('REJECT', 'MARK_RISKY'))) < ?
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

    private static final String COUNT_CANDIDATES = "WITH eligible AS (" + ELIGIBLE_SPOTS + """
            )
            SELECT (SELECT count(*) FROM eligible) AS spots,
                   (SELECT count(*) FROM spot_endings WHERE parking_spot_id IN (SELECT spot_id FROM eligible))
                 + (SELECT count(*) FROM spot_owners WHERE parking_spot_id IN (SELECT spot_id FROM eligible)) AS notes
            """;

    private static final String DELETE_BATCH = "WITH picked AS (" + ELIGIBLE_SPOTS + """
                LIMIT ?
            ), gone_endings AS (
                DELETE FROM spot_endings e USING picked p WHERE e.parking_spot_id = p.spot_id RETURNING 1
            ), gone_owners AS (
                DELETE FROM spot_owners o USING picked p WHERE o.parking_spot_id = p.spot_id RETURNING 1
            )
            SELECT (SELECT count(*) FROM picked) AS spots,
                   (SELECT count(*) FROM gone_endings) + (SELECT count(*) FROM gone_owners) AS notes
            """;

    private static final Logger log = LoggerFactory.getLogger(SpotNotesRetentionJob.class);

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final AppealSettings appealSettings;
    private final boolean enabled;
    private final boolean dryRun;
    private final Duration retention;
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
            @Value("${parkio.moderation.spot-notes-retention.batch-size:1000}") int batchSize,
            @Value("${parkio.moderation.spot-notes-retention.max-batches-per-run:50}") int maxBatchesPerRun) {
        if (retention.isNegative() || retention.isZero()) {
            throw new IllegalArgumentException("parkio.moderation.spot-notes-retention.retention must be positive");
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
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
        Gauge.builder(DRY_RUN_CANDIDATES, dryRunCandidates, AtomicLong::get)
                .description("Notes about ended spots and spot owners the retention job would delete "
                        + "(dry run; 0 otherwise)")
                .register(registry);
    }

    @Scheduled(initialDelayString = "PT5M",
            fixedDelayString = "${parkio.moderation.spot-notes-retention.fixed-delay:PT6H}")
    public void scheduledRun() {
        run();
    }

    /** One run; returns the rows deleted, or in dry run the rows that would be. */
    public long run() {
        if (!enabled) {
            dryRunCandidates.set(0);
            return 0;
        }
        Instant now = clock.instant();
        Timestamp endCutoff = Timestamp.from(now.minus(retention));
        // A case closed inside the appeal window can still be appealed, even with a shorter retention.
        Duration caseAge = retention.compareTo(appealSettings.window()) >= 0 ? retention : appealSettings.window();
        Timestamp caseCutoff = Timestamp.from(now.minus(caseAge));
        if (dryRun) {
            Map<String, Object> counted = jdbc.queryForMap(COUNT_CANDIDATES, endCutoff, caseCutoff, caseCutoff);
            long notes = ((Number) counted.get("notes")).longValue();
            dryRunCandidates.set(notes);
            log.info("spot-notes retention dry run: {} rows about {} spots gone longer than {} would be deleted",
                    notes, ((Number) counted.get("spots")).longValue(), retention);
            return notes;
        }
        dryRunCandidates.set(0);
        long deleted = 0;
        long spots = 0;
        for (int batch = 0; batch < maxBatchesPerRun; batch++) {
            Map<String, Object> done = jdbc.queryForMap(DELETE_BATCH, endCutoff, caseCutoff, caseCutoff, batchSize);
            long picked = ((Number) done.get("spots")).longValue();
            spots += picked;
            deleted += ((Number) done.get("notes")).longValue();
            if (picked < batchSize) {
                break;
            }
        }
        log.info("spot-notes retention: deleted {} rows about {} spots gone longer than {}", deleted, spots, retention);
        return deleted;
    }
}
