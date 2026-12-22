package com.parkio.parking.infrastructure.lifecycle;

import io.micrometer.core.instrument.FunctionCounter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * The clean-up of records that only ever grew: one job per kind of record, each with the switches
 * {@code parkio.lifecycle.<job>.enabled|dry-run|retention|batch-size}. Each job starts in dry run: it
 * deletes nothing, logs one line per run with the number of rows it would delete and exposes that
 * number as the gauge {@code parkio_parking_<job>_dry_run_candidates}. Switched to a real run, it
 * deletes at most one batch per table per run, oldest first, logs the number and adds it to the counter
 * {@code parkio_parking_<job>_deleted_total}; the next run goes on, so a stop or a restart loses
 * nothing, and a row already deleted is simply not found again.
 *
 * <ul>
 *   <li>{@code outcome-trigger-retention}: outcome evaluation triggers the job has processed. A
 *       dead-lettered trigger is the operator's signal and is kept.</li>
 *   <li>{@code municipal-sync-run-retention}: sync runs no occupancy reading or import refers to. A
 *       source's newest run and its newest successful run are kept whatever their age, so the health
 *       and quality reports still show when a stopped feed last ran and last succeeded.</li>
 *   <li>{@code outbox-deadletter-retention}: dead-lettered outbox events an operator acknowledged (the
 *       transport purge deletes only published events), aged from the acknowledgement: an event the
 *       operator acknowledged yesterday stays its full period, however old it is. A row flagged without
 *       an acknowledgement time ages from its creation. Their recovery audit rows stay.</li>
 *   <li>{@code decision-audit-retention}: decision audit rows by evaluation time.</li>
 *   <li>{@code calibration-retention}: readiness assessments, then the calibration reports no
 *       remaining assessment refers to, then calibration observations, by the time each was stored, then
 *       the failed runs on evaluations the calibration job no longer reads.</li>
 *   <li>the {@link RecordGroupRetention} beans: records that live in several tables and go together, one
 *       record per transaction.</li>
 * </ul>
 */
@Component
public class ParkingRecordRetentionJob {

    private static final Logger log = LoggerFactory.getLogger(ParkingRecordRetentionJob.class);

    /** The source health service reads the last 24 hours of runs. */
    static final Duration MIN_SYNC_RUN_RETENTION = Duration.ofDays(1);

    static final Target OUTCOME_TRIGGERS = new Target("outcome_evaluation_triggers",
            "processed = true AND dead_lettered = false AND created_at < ?", "created_at");

    static final Target SYNC_RUNS = new Target("municipal_source_sync_runs", """
            started_at < ? AND status <> 'RUNNING'
              AND NOT EXISTS (SELECT 1 FROM municipal_occupancy_snapshots o
                              WHERE o.sync_run_id = municipal_source_sync_runs.id)
              AND NOT EXISTS (SELECT 1 FROM municipal_osm_import_runs i
                              WHERE i.sync_run_id = municipal_source_sync_runs.id)
              AND NOT EXISTS (SELECT 1 FROM municipal_izelman_import_runs z
                              WHERE z.sync_run_id = municipal_source_sync_runs.id)
              AND EXISTS (SELECT 1 FROM municipal_source_sync_runs newer
                          WHERE newer.source_id = municipal_source_sync_runs.source_id
                            AND newer.started_at > municipal_source_sync_runs.started_at)
              AND (municipal_source_sync_runs.status NOT IN ('SUCCESS', 'PARTIAL_SUCCESS')
                   OR EXISTS (SELECT 1 FROM municipal_source_sync_runs newer
                              WHERE newer.source_id = municipal_source_sync_runs.source_id
                                AND newer.status IN ('SUCCESS', 'PARTIAL_SUCCESS')
                                AND newer.completed_at IS NOT NULL
                                AND newer.started_at > municipal_source_sync_runs.started_at))
            """, "started_at");

    static final Target ACKNOWLEDGED_DEADLETTERS = new Target("outbox_events",
            "dead_lettered = true AND acknowledged_deadletter = true AND COALESCE(acknowledged_at, created_at) < ?",
            "COALESCE(acknowledged_at, created_at)");

    static final Target DECISION_AUDIT = new Target("decision_audit", "evaluated_at < ?", "evaluated_at");

    /** In this order: an assessment refers to its report. */
    static final List<Target> CALIBRATION = List.of(
            new Target("calibration_readiness_assessment", "created_at < ?", "created_at"),
            new Target("calibration_report", """
                    created_at < ?
                      AND NOT EXISTS (SELECT 1 FROM calibration_readiness_assessment a
                                      WHERE a.calibration_report_id = calibration_report.report_id)
                    """, "created_at"),
            new Target("calibration_observation", "created_at < ?", "created_at"),
            // The job tries a set-aside evaluation once a day while it is inside its period.
            new Target("trust_calibration_attempts", "evaluation_id", "updated_at < ?", "updated_at"),
            new Target("fraud_calibration_attempts", "evaluation_id", "updated_at < ?", "updated_at"));

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final List<Job> jobs;

    /** One job's switches. */
    public record Settings(boolean enabled, boolean dryRun, Duration retention, int batchSize) {
        public Settings {
            if (retention == null || retention.isNegative() || retention.isZero()) {
                throw new IllegalArgumentException("retention must be a positive period");
            }
            if (batchSize < 1) {
                throw new IllegalArgumentException("batch-size must be at least 1");
            }
        }
    }

    /** A table, its key, the rows of it the job may delete (one {@code ?}: the cutoff), and their age order. */
    record Target(String table, String key, String predicate, String order) {
        Target(String table, String predicate, String order) {
            this(table, "id", predicate, order);
        }
    }

    /** What a job counts in dry run and deletes otherwise, up to a cutoff. */
    private interface Work {
        long count(Instant cutoff);

        long delete(Instant cutoff, int batchSize);
    }

    private record Job(String name, Settings settings, Work work, AtomicLong candidates, AtomicLong deleted) {
    }

    @Autowired
    public ParkingRecordRetentionJob(
            JdbcTemplate jdbc, Clock clock, MeterRegistry meters, List<RecordGroupRetention> groups,
            @Value("${parkio.lifecycle.outcome-trigger-retention.enabled:true}") boolean triggersEnabled,
            @Value("${parkio.lifecycle.outcome-trigger-retention.dry-run:true}") boolean triggersDryRun,
            @Value("${parkio.lifecycle.outcome-trigger-retention.retention:P30D}") Duration triggersRetention,
            @Value("${parkio.lifecycle.outcome-trigger-retention.batch-size:5000}") int triggersBatchSize,
            @Value("${parkio.lifecycle.municipal-sync-run-retention.enabled:true}") boolean runsEnabled,
            @Value("${parkio.lifecycle.municipal-sync-run-retention.dry-run:true}") boolean runsDryRun,
            @Value("${parkio.lifecycle.municipal-sync-run-retention.retention:P30D}") Duration runsRetention,
            @Value("${parkio.lifecycle.municipal-sync-run-retention.batch-size:5000}") int runsBatchSize,
            @Value("${parkio.lifecycle.outbox-deadletter-retention.enabled:true}") boolean deadlettersEnabled,
            @Value("${parkio.lifecycle.outbox-deadletter-retention.dry-run:true}") boolean deadlettersDryRun,
            @Value("${parkio.lifecycle.outbox-deadletter-retention.retention:P30D}") Duration deadlettersRetention,
            @Value("${parkio.lifecycle.outbox-deadletter-retention.batch-size:5000}") int deadlettersBatchSize,
            @Value("${parkio.lifecycle.decision-audit-retention.enabled:true}") boolean auditEnabled,
            @Value("${parkio.lifecycle.decision-audit-retention.dry-run:true}") boolean auditDryRun,
            @Value("${parkio.lifecycle.decision-audit-retention.retention:P365D}") Duration auditRetention,
            @Value("${parkio.lifecycle.decision-audit-retention.batch-size:5000}") int auditBatchSize,
            @Value("${parkio.lifecycle.calibration-retention.enabled:true}") boolean calibrationEnabled,
            @Value("${parkio.lifecycle.calibration-retention.dry-run:true}") boolean calibrationDryRun,
            @Value("${parkio.lifecycle.calibration-retention.retention:P180D}") Duration calibrationRetention,
            @Value("${parkio.lifecycle.calibration-retention.batch-size:5000}") int calibrationBatchSize) {
        this(jdbc, clock, meters,
                new Settings(triggersEnabled, triggersDryRun, triggersRetention, triggersBatchSize),
                new Settings(runsEnabled, runsDryRun, runsRetention, runsBatchSize),
                new Settings(deadlettersEnabled, deadlettersDryRun, deadlettersRetention, deadlettersBatchSize),
                new Settings(auditEnabled, auditDryRun, auditRetention, auditBatchSize),
                new Settings(calibrationEnabled, calibrationDryRun, calibrationRetention, calibrationBatchSize),
                groups);
    }

    /** Without the jobs over record groups. */
    public ParkingRecordRetentionJob(JdbcTemplate jdbc, Clock clock, MeterRegistry meters,
                                     Settings outcomeTriggers, Settings syncRuns, Settings deadletters,
                                     Settings decisionAudit, Settings calibration) {
        this(jdbc, clock, meters, outcomeTriggers, syncRuns, deadletters, decisionAudit, calibration, List.of());
    }

    public ParkingRecordRetentionJob(JdbcTemplate jdbc, Clock clock, MeterRegistry meters,
                                     Settings outcomeTriggers, Settings syncRuns, Settings deadletters,
                                     Settings decisionAudit, Settings calibration,
                                     List<RecordGroupRetention> groups) {
        if (syncRuns.retention().compareTo(MIN_SYNC_RUN_RETENTION) < 0) {
            throw new IllegalArgumentException(
                    "parkio.lifecycle.municipal-sync-run-retention.retention must be at least P1D");
        }
        this.jdbc = jdbc;
        this.clock = clock;
        List<Job> all = new ArrayList<>(List.of(
                job("outcome-trigger-retention", outcomeTriggers, new RowWork(List.of(OUTCOME_TRIGGERS))),
                job("municipal-sync-run-retention", syncRuns, new RowWork(List.of(SYNC_RUNS))),
                job("outbox-deadletter-retention", deadletters, new RowWork(List.of(ACKNOWLEDGED_DEADLETTERS))),
                job("decision-audit-retention", decisionAudit, new RowWork(List.of(DECISION_AUDIT))),
                job("calibration-retention", calibration, new RowWork(CALIBRATION))));
        groups.forEach(group -> all.add(job(group.name(), group.settings(), new GroupWork(group))));
        this.jobs = List.copyOf(all);
        for (Job job : jobs) {
            Gauge.builder("parkio.parking." + job.name().replace('-', '_') + ".dry_run_candidates",
                            job.candidates(), AtomicLong::get)
                    .description("Rows the " + job.name() + " job would delete (dry run)")
                    .register(meters);
            FunctionCounter.builder("parkio.parking." + job.name().replace('-', '_') + ".deleted",
                            job.deleted(), AtomicLong::get)
                    .description("Rows the " + job.name() + " job deleted")
                    .register(meters);
        }
    }

    private static Job job(String name, Settings settings, Work work) {
        return new Job(name, settings, work, new AtomicLong(), new AtomicLong());
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void cleanup() {
        for (Job job : jobs) {
            try {
                run(job);
            } catch (RuntimeException failure) {
                // One table's failure must not stop the other jobs; the next run tries again.
                log.warn("retention job={} failed: {}", job.name(), failure.toString());
            }
        }
    }

    /** @return rows deleted, or in dry run the rows that would be deleted */
    public long run(String name) {
        return run(jobs.stream().filter(job -> job.name().equals(name)).findFirst()
                .orElseThrow(() -> new IllegalArgumentException("unknown retention job " + name)));
    }

    private long run(Job job) {
        Settings settings = job.settings();
        if (!settings.enabled()) {
            job.candidates().set(0);
            return 0;
        }
        Instant cutoff = clock.instant().minus(settings.retention());
        if (settings.dryRun()) {
            long would = job.work().count(cutoff);
            job.candidates().set(would);
            log.info("retention dry run job={} candidates={} retention={} (nothing deleted)",
                    job.name(), would, settings.retention());
            return would;
        }
        job.candidates().set(0);
        long deleted = job.work().delete(cutoff, settings.batchSize());
        job.deleted().addAndGet(deleted);
        log.info("retention job={} deleted={} batchSize={} retention={}",
                job.name(), deleted, settings.batchSize(), settings.retention());
        return deleted;
    }

    /** Rows that go on their own: one batch per table. */
    private final class RowWork implements Work {
        private final List<Target> targets;

        private RowWork(List<Target> targets) {
            this.targets = targets;
        }

        @Override
        public long count(Instant cutoff) {
            long rows = 0;
            for (Target target : targets) {
                Long count = jdbc.queryForObject("SELECT count(*) FROM " + target.table() + " WHERE "
                        + target.predicate(), Long.class, Timestamp.from(cutoff));
                rows += count == null ? 0 : count;
            }
            return rows;
        }

        @Override
        public long delete(Instant cutoff, int batchSize) {
            long deleted = 0;
            for (Target target : targets) {
                // A row another transaction holds is left for the next run. Waiting for it while holding the rows
                // before it could end in a deadlock with an account erasure, which takes its rows in its own order.
                deleted += jdbc.update("DELETE FROM " + target.table() + " WHERE " + target.key() + " IN (SELECT "
                        + target.key() + " FROM " + target.table() + " WHERE " + target.predicate()
                        + " ORDER BY " + target.order() + " LIMIT ? FOR UPDATE SKIP LOCKED)",
                        Timestamp.from(cutoff), batchSize);
            }
            return deleted;
        }
    }

    private record GroupWork(RecordGroupRetention group) implements Work {
        @Override
        public long count(Instant cutoff) {
            return group.countRows(cutoff);
        }

        @Override
        public long delete(Instant cutoff, int batchSize) {
            return group.deleteBatch(cutoff, batchSize);
        }
    }
}
