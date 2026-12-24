package com.parkio.moderation.infrastructure.lifecycle;

import com.parkio.moderation.application.AccountErasureHandler;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Owner decision D-P7 for what erasures before it left stored: their text is deleted and their id removed, not only
 * hidden. Account erasure has done both since D-P7 ({@link AccountErasureHandler}); an erasure before it kept the
 * erased user's report descriptions and appeal notes, and kept an erased staff member's id on their decisions and on
 * the appeals they resolved. The first erasure handler also kept a reporter's or appellant's own id on a row that
 * would have collided with a sentinel row, which the sentinel exemption (V14) has allowed since. And a copy of a case
 * loaded before an erasure, saved after it, could write the erased id back into the case's target, owner or assignee,
 * until the erasure gave the cases it rewrites a new version. An erasure by an image from before
 * {@code sharer_case_links} (V30), during a release or after a step back, leaves an administrator's id there.
 *
 * <p>This job finishes those erasures: it deletes the text of every report and appeal filed by an erased user (the
 * sentinel, or an id in {@code erased_user_tombstones}) and puts the sentinel in place of every erased id in those
 * eight id columns. It has no period: who was erased is read from the tombstones, so it finds the rows of any erasure,
 * however old. It keeps everything erasure keeps: the decisions and their notes, the appeals' resolutions and their
 * notes, and every row of a user who was not erased. No tombstone names the sentinel; every tombstone test leaves it
 * out all the same, so a row the job has changed never matches again.
 *
 * <p>It ships in dry run: it only counts the rows each column would change, as the gauge {@link #DRY_RUN_CANDIDATES}
 * (tag {@code column}) and one log line, until {@code parkio.moderation.erasure-backfill.dry-run} is false. Each
 * batch is its own statement and transaction and changes only rows that still need it, so a run can stop anywhere,
 * runs on several instances do not clash, and a run after the work is done changes nothing. A run stops after
 * {@code max-batches-per-run} batches, the columns in order; the rest waits for the next run. A changed appeal or
 * case gets a new version, so a copy loaded before cannot write the old values back. Deleted text cannot be
 * restored.
 */
@Component
public class ErasureBackfillJob {

    public static final String DRY_RUN_CANDIDATES = "parkio.moderation.erasure_backfill.dry_run_candidates";

    private static final Logger log = LoggerFactory.getLogger(ErasureBackfillJob.class);

    /**
     * One column the job cleans: how it counts the rows left and how it changes one batch of them. Every statement
     * takes {@code :sentinel}; a batch also takes {@code :batchSize}.
     */
    private record Column(String name, String count, String batch) {
    }

    private static final List<Column> COLUMNS = List.of(
            new Column("user_reports.description", """
                    SELECT count(*) FROM user_reports r
                    WHERE r.description IS NOT NULL
                      AND (r.reporter_user_id = :sentinel
                           OR EXISTS (SELECT 1 FROM erased_user_tombstones t
                                      WHERE t.auth_user_id = r.reporter_user_id AND t.auth_user_id <> :sentinel))
                    """, """
                    UPDATE user_reports SET description = NULL
                    WHERE id IN (SELECT r.id FROM user_reports r
                                 WHERE r.description IS NOT NULL
                                   AND (r.reporter_user_id = :sentinel
                                        OR EXISTS (SELECT 1 FROM erased_user_tombstones t
                                                   WHERE t.auth_user_id = r.reporter_user_id
                                                     AND t.auth_user_id <> :sentinel))
                                 LIMIT :batchSize)
                      AND description IS NOT NULL
                    """),
            new Column("appeals.note", """
                    SELECT count(*) FROM appeals a
                    WHERE a.note IS NOT NULL
                      AND (a.appeal_user_id = :sentinel
                           OR EXISTS (SELECT 1 FROM erased_user_tombstones t
                                      WHERE t.auth_user_id = a.appeal_user_id AND t.auth_user_id <> :sentinel))
                    """, """
                    UPDATE appeals SET note = NULL, version = version + 1
                    WHERE id IN (SELECT a.id FROM appeals a
                                 WHERE a.note IS NOT NULL
                                   AND (a.appeal_user_id = :sentinel
                                        OR EXISTS (SELECT 1 FROM erased_user_tombstones t
                                                   WHERE t.auth_user_id = a.appeal_user_id
                                                     AND t.auth_user_id <> :sentinel))
                                 LIMIT :batchSize)
                      AND note IS NOT NULL
                    """),
            new Column("user_reports.reporter_user_id", """
                    SELECT count(*) FROM user_reports r
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = r.reporter_user_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE user_reports r SET reporter_user_id = :sentinel
                    WHERE r.id IN (SELECT p.id FROM user_reports p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.reporter_user_id AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = r.reporter_user_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("appeals.appeal_user_id", """
                    SELECT count(*) FROM appeals a
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = a.appeal_user_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE appeals a SET appeal_user_id = :sentinel, version = a.version + 1
                    WHERE a.id IN (SELECT p.id FROM appeals p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.appeal_user_id AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = a.appeal_user_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("appeals.resolver_moderator_id", """
                    SELECT count(*) FROM appeals a
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = a.resolver_moderator_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE appeals a SET resolver_moderator_id = :sentinel, version = a.version + 1
                    WHERE a.id IN (SELECT p.id FROM appeals p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.resolver_moderator_id AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = a.resolver_moderator_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("moderation_decisions.moderator_id", """
                    SELECT count(*) FROM moderation_decisions d
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = d.moderator_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE moderation_decisions d SET moderator_id = :sentinel
                    WHERE d.id IN (SELECT p.id FROM moderation_decisions p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.moderator_id AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = d.moderator_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("moderation_cases.target_id", """
                    SELECT count(*) FROM moderation_cases c
                    WHERE c.target_type = 'USER'
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = c.target_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE moderation_cases c SET target_id = :sentinel, version = c.version + 1
                    WHERE c.id IN (SELECT p.id FROM moderation_cases p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.target_id AND t.auth_user_id <> :sentinel
                                   WHERE p.target_type = 'USER'
                                   LIMIT :batchSize)
                      AND c.target_type = 'USER'
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = c.target_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("moderation_cases.owner_user_id", """
                    SELECT count(*) FROM moderation_cases c
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = c.owner_user_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE moderation_cases c SET owner_user_id = :sentinel, version = c.version + 1
                    WHERE c.id IN (SELECT p.id FROM moderation_cases p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.owner_user_id AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = c.owner_user_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("moderation_cases.assigned_moderator_id", """
                    SELECT count(*) FROM moderation_cases c
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = c.assigned_moderator_id AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE moderation_cases c SET assigned_moderator_id = :sentinel, version = c.version + 1
                    WHERE c.id IN (SELECT p.id FROM moderation_cases p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.assigned_moderator_id AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = c.assigned_moderator_id AND t.auth_user_id <> :sentinel)
                    """),
            new Column("sharer_case_links.opened_by", """
                    SELECT count(*) FROM sharer_case_links l
                    WHERE EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = l.opened_by AND t.auth_user_id <> :sentinel)
                    """, """
                    UPDATE sharer_case_links l SET opened_by = :sentinel
                    WHERE l.id IN (SELECT p.id FROM sharer_case_links p
                                   JOIN erased_user_tombstones t
                                     ON t.auth_user_id = p.opened_by AND t.auth_user_id <> :sentinel
                                   LIMIT :batchSize)
                      AND EXISTS (SELECT 1 FROM erased_user_tombstones t
                                  WHERE t.auth_user_id = l.opened_by AND t.auth_user_id <> :sentinel)
                    """));

    private final NamedParameterJdbcTemplate jdbc;
    private final boolean enabled;
    private final boolean dryRun;
    private final int batchSize;
    private final int maxBatchesPerRun;
    private final Map<String, AtomicLong> dryRunCandidates = new LinkedHashMap<>();

    public ErasureBackfillJob(
            JdbcTemplate jdbc,
            MeterRegistry registry,
            @Value("${parkio.moderation.erasure-backfill.enabled:true}") boolean enabled,
            @Value("${parkio.moderation.erasure-backfill.dry-run:true}") boolean dryRun,
            @Value("${parkio.moderation.erasure-backfill.batch-size:500}") int batchSize,
            @Value("${parkio.moderation.erasure-backfill.max-batches-per-run:50}") int maxBatchesPerRun) {
        if (batchSize < 1 || maxBatchesPerRun < 1) {
            throw new IllegalArgumentException(
                    "erasure backfill batch-size and max-batches-per-run must be at least 1");
        }
        this.jdbc = new NamedParameterJdbcTemplate(jdbc);
        this.enabled = enabled;
        this.dryRun = dryRun;
        this.batchSize = batchSize;
        this.maxBatchesPerRun = maxBatchesPerRun;
        for (Column column : COLUMNS) {
            AtomicLong candidates = new AtomicLong();
            dryRunCandidates.put(column.name(), candidates);
            Gauge.builder(DRY_RUN_CANDIDATES, candidates, AtomicLong::get)
                    .tag("column", column.name())
                    .description("Rows of erased users the erasure backfill would change in this column "
                            + "(dry run; 0 otherwise)")
                    .register(registry);
        }
    }

    @Scheduled(initialDelayString = "PT5M",
            fixedDelayString = "${parkio.moderation.erasure-backfill.fixed-delay:PT6H}")
    public void scheduledRun() {
        run();
    }

    /**
     * One run; returns, per column in the order they are cleaned, the rows changed, or in dry run the rows that
     * would be. Switched off, it returns zeros; a column the run did not reach before its batch cap shows 0.
     */
    public Map<String, Long> run() {
        MapSqlParameterSource parameters = new MapSqlParameterSource()
                .addValue("sentinel", AccountErasureHandler.ERASED_USER_SENTINEL)
                .addValue("batchSize", batchSize);
        Map<String, Long> result = new LinkedHashMap<>();
        int batchesLeft = maxBatchesPerRun;
        boolean stoppedAtCap = false;
        for (Column column : COLUMNS) {
            long rows = 0;
            if (enabled && dryRun) {
                Long counted = jdbc.queryForObject(column.count(), parameters, Long.class);
                rows = counted == null ? 0 : counted;
            } else if (enabled) {
                while (true) {
                    if (batchesLeft == 0) {
                        stoppedAtCap = true;
                        break;
                    }
                    batchesLeft--;
                    int changed = jdbc.update(column.batch(), parameters);
                    rows += changed;
                    if (changed < batchSize) {
                        break;
                    }
                }
            }
            result.put(column.name(), rows);
            dryRunCandidates.get(column.name()).set(enabled && dryRun ? rows : 0);
        }
        if (enabled && dryRun) {
            log.info("erasure backfill dry run: rows of erased users that would change, per column: {}", result);
        } else if (enabled) {
            log.info("erasure backfill: rows of erased users changed, per column: {}{}", result, stoppedAtCap
                    ? "; stopped after " + maxBatchesPerRun + " batches, the rest waits for the next run" : "");
        }
        return Collections.unmodifiableMap(result);
    }
}
