package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.application.admin.AdminAuditDetails;
import com.parkio.auth.application.admin.AdminAuditTargets;
import com.parkio.auth.infrastructure.lifecycle.SignInDataRetentionJob.Settings;
import com.parkio.auth.infrastructure.recovery.RecoveryReplayLaunch;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * What the administrative audit log keeps about a deleted account (PRIV-001, "Admin audit log"). A row about an
 * account that was erased loses its personal parts once the period has passed since the deletion was requested and
 * since the row was written: the reason an administrator typed, the correlation and trace ids, and every detail that
 * is not one of the codes and counts {@link AdminAuditDetails#withoutPersonalParts()} keeps (a session or case id,
 * a case's reason, the address a bootstrap row names). The row stays, with who did what to which account id, when
 * and with which result.
 *
 * <p>Only an account that is {@code ERASED} and has a tombstone counts, so a living account, one whose deletion is
 * still running and one a restored backup brought back are left alone. A row an erased account wrote about somebody
 * else belongs to that other account and is left alone too.
 *
 * <p>It has the shape of the other clean-up jobs of this service ({@link SignInDataRetentionJob}): it ships in dry
 * run, where it only counts the rows it would change (one log line and the gauge {@link #DRY_RUN_CANDIDATES}).
 * Switched to a real run, it changes at most one batch per run, in one transaction; a stopped run leaves no row half
 * changed and the next run continues, because a changed row no longer matches. Two instances never wait for each
 * other: each skips the rows the other holds. It locks only the audit rows of its batch. Cleared text cannot be
 * restored.
 */
@Component
@Profile("!" + RecoveryReplayLaunch.PROFILE)
public class ErasedAccountAuditRetentionJob {

    static final String DRY_RUN_CANDIDATES = "parkio.auth.erased_account_audit_retention.dry_run_candidates";

    /**
     * The appeal window, and a guard: a period typed without its unit is read as milliseconds ({@code 180} is 0.18
     * seconds), and what is cleared cannot be restored.
     */
    static final Duration SHORTEST_PERIOD = Duration.ofDays(30);

    private static final String JOB = "erased-account-audit-retention";

    private static final Logger log = LoggerFactory.getLogger(ErasedAccountAuditRetentionJob.class);

    private static final String KEPT_DETAIL =
            "\"(role|revokedCount|errorCode|origin)\":(\"[A-Z][A-Z0-9_]{0,63}\"|-?[0-9]+)";

    /**
     * Stored details that hold nothing but what stays, written as {@link AdminAuditDetails#toJson()} writes them.
     * Anything else, unreadable JSON included, still has something to clear.
     */
    static final String KEPT_DETAILS = "^\\{" + KEPT_DETAIL + "(," + KEPT_DETAIL + ")*\\}$";

    /** Parameters: the target type, the cutoff twice, {@link #KEPT_DETAILS}. */
    static final String ELIGIBLE = """
              FROM admin_audit_events a
              JOIN auth_users u ON u.id = a.target_resource_id AND u.status = 'ERASED'
              JOIN erased_user_tombstones t ON t.auth_user_id = u.id
             WHERE a.target_resource_type = ?
               AND t.erased_at < ?
               AND a.occurred_at < ?
               AND (a.reason IS NOT NULL OR a.correlation_id IS NOT NULL OR a.trace_id IS NOT NULL
                    OR a.metadata_json !~ ?)
            """;

    static final String COUNT = "SELECT count(*)" + ELIGIBLE;

    static final String SELECT_BATCH =
            "SELECT a.id, a.metadata_json" + ELIGIBLE + " LIMIT ? FOR UPDATE OF a SKIP LOCKED";

    private static final String CLEAR = """
            UPDATE admin_audit_events
               SET reason = NULL, correlation_id = NULL, trace_id = NULL, metadata_json = ?
             WHERE id = ?
            """;

    private final JdbcTemplate jdbc;
    private final TransactionTemplate transaction;
    private final Clock clock;
    private final Settings settings;
    private final AtomicLong dryRunCandidates = new AtomicLong();

    private record Row(UUID id, String metadataJson) {
    }

    @Autowired
    public ErasedAccountAuditRetentionJob(
            JdbcTemplate jdbc, PlatformTransactionManager transactions, Clock clock, MeterRegistry meters,
            @Value("${parkio.auth.erased-account-audit-retention.enabled:true}") boolean enabled,
            @Value("${parkio.auth.erased-account-audit-retention.dry-run:true}") boolean dryRun,
            @Value("${parkio.auth.erased-account-audit-retention.retention:P90D}") Duration retention,
            @Value("${parkio.auth.erased-account-audit-retention.batch-size:1000}") int batchSize) {
        this(jdbc, transactions, clock, meters, new Settings(enabled, dryRun, retention, batchSize));
    }

    ErasedAccountAuditRetentionJob(JdbcTemplate jdbc, PlatformTransactionManager transactions, Clock clock,
                                   MeterRegistry meters, Settings settings) {
        if (settings.retention().compareTo(SHORTEST_PERIOD) < 0) {
            throw new IllegalArgumentException(
                    "parkio.auth.erased-account-audit-retention.retention must be at least P30D");
        }
        this.jdbc = jdbc;
        this.transaction = new TransactionTemplate(transactions);
        this.clock = clock;
        this.settings = settings;
        Gauge.builder(DRY_RUN_CANDIDATES, dryRunCandidates, AtomicLong::get)
                .description("Audit rows about deleted accounts the clean-up would clear of personal parts (dry run)")
                .register(meters);
    }

    Settings settings() {
        return settings;
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void scheduledRun() {
        run();
    }

    /** @return rows cleared, or in dry run the rows that would be */
    public long run() {
        if (!settings.enabled()) {
            return 0;
        }
        Timestamp cutoff = Timestamp.from(clock.instant().minus(settings.retention()));
        if (settings.dryRun()) {
            Long count = jdbc.queryForObject(COUNT, Long.class,
                    AdminAuditTargets.AUTH_USER, cutoff, cutoff, KEPT_DETAILS);
            long would = count == null ? 0 : count;
            dryRunCandidates.set(would);
            log.info("retention dry run job={} candidates={} retention={} (nothing changed)",
                    JOB, would, settings.retention());
            return would;
        }
        Integer cleared = transaction.execute(status -> clearBatch(cutoff));
        long rows = cleared == null ? 0 : cleared;
        log.info("retention job={} cleared={} batchSize={} retention={}",
                JOB, rows, settings.batchSize(), settings.retention());
        return rows;
    }

    private int clearBatch(Timestamp cutoff) {
        List<Row> batch = jdbc.query(SELECT_BATCH,
                (rs, n) -> new Row(rs.getObject("id", UUID.class), rs.getString("metadata_json")),
                AdminAuditTargets.AUTH_USER, cutoff, cutoff, KEPT_DETAILS, settings.batchSize());
        jdbc.batchUpdate(CLEAR, batch.stream()
                .map(row -> new Object[] {remainingDetails(row.metadataJson()), row.id()})
                .toList());
        return batch.size();
    }

    private static String remainingDetails(String metadataJson) {
        AdminAuditDetails details = AdminAuditDetails.parse(metadataJson);
        return details == null ? null : details.withoutPersonalParts().toJson();
    }
}
