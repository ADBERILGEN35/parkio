package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.infrastructure.recovery.RecoveryReplayLaunch;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.util.concurrent.atomic.AtomicLong;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * D-P21 (AUTHAPI-14, AUTHINF-05): the clean-up of sign-in data, one switch per job in the C18 shape
 * ({@code parkio.auth.<job>.enabled|dry-run|retention|batch-size}). Each job starts in dry run: it deletes nothing,
 * logs one line per run with the number of rows it would delete and exposes that number as the gauge
 * {@code parkio_auth_<job>_dry_run_candidates}. Switched to a real run, it deletes at most one batch per run,
 * oldest first; the next run continues, so a restart loses nothing.
 *
 * <ul>
 *   <li>Password-reset links that expired more than the period ago (used or not: a link is used up long before it
 *       expires, and an expired link is refused anyway).</li>
 *   <li>Registration invitations that were never used and expired more than the period ago: not spent and not
 *       reserved for an account. An invitation that admitted an account (spent), or that an unverified account
 *       still holds, is the record of who let that account in and is never deleted.</li>
 * </ul>
 *
 * <p>E-mail verification links have no rows of their own: an account's current link is a column of
 * {@code auth_users}, replaced by every new link and cleared at verification, so there is nothing to purge.
 */
@Component
@Profile("!" + RecoveryReplayLaunch.PROFILE)
public class SignInDataRetentionJob {

    private static final Logger log = LoggerFactory.getLogger(SignInDataRetentionJob.class);

    static final String RESET_TOKEN_PREDICATE = "expires_at < ?";
    static final String NEVER_USED_INVITE_PREDICATE =
            "expires_at < ? AND consumed_at IS NULL AND reserved_by_user_id IS NULL";

    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final Settings resetTokens;
    private final Settings invites;
    private final AtomicLong resetTokenCandidates = new AtomicLong();
    private final AtomicLong inviteCandidates = new AtomicLong();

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

    @Autowired
    public SignInDataRetentionJob(
            JdbcTemplate jdbc, Clock clock, MeterRegistry meters,
            @Value("${parkio.auth.password-reset-token-retention.enabled:true}") boolean resetTokensEnabled,
            @Value("${parkio.auth.password-reset-token-retention.dry-run:true}") boolean resetTokensDryRun,
            @Value("${parkio.auth.password-reset-token-retention.retention:P30D}") Duration resetTokenRetention,
            @Value("${parkio.auth.password-reset-token-retention.batch-size:1000}") int resetTokenBatchSize,
            @Value("${parkio.auth.registration-invite-retention.enabled:true}") boolean invitesEnabled,
            @Value("${parkio.auth.registration-invite-retention.dry-run:true}") boolean invitesDryRun,
            @Value("${parkio.auth.registration-invite-retention.retention:P30D}") Duration inviteRetention,
            @Value("${parkio.auth.registration-invite-retention.batch-size:1000}") int inviteBatchSize) {
        this(jdbc, clock, meters,
                new Settings(resetTokensEnabled, resetTokensDryRun, resetTokenRetention, resetTokenBatchSize),
                new Settings(invitesEnabled, invitesDryRun, inviteRetention, inviteBatchSize));
    }

    public SignInDataRetentionJob(JdbcTemplate jdbc, Clock clock, MeterRegistry meters,
                                  Settings resetTokens, Settings invites) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.resetTokens = resetTokens;
        this.invites = invites;
        Gauge.builder("parkio.auth.password_reset_token_retention.dry_run_candidates", resetTokenCandidates,
                        AtomicLong::get)
                .description("Password-reset links the clean-up would delete (dry run)")
                .register(meters);
        Gauge.builder("parkio.auth.registration_invite_retention.dry_run_candidates", inviteCandidates,
                        AtomicLong::get)
                .description("Never-used registration invitations the clean-up would delete (dry run)")
                .register(meters);
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void cleanup() {
        cleanupPasswordResetTokens();
        cleanupRegistrationInvites();
    }

    /** @return rows deleted, or in dry run the rows that would be deleted */
    public int cleanupPasswordResetTokens() {
        return run("password-reset-token-retention", "password_reset_tokens", RESET_TOKEN_PREDICATE, "expires_at",
                resetTokens, resetTokenCandidates);
    }

    /** @return rows deleted, or in dry run the rows that would be deleted */
    public int cleanupRegistrationInvites() {
        return run("registration-invite-retention", "registration_invites", NEVER_USED_INVITE_PREDICATE,
                "expires_at", invites, inviteCandidates);
    }

    private int run(String job, String table, String predicate, String order, Settings settings,
                    AtomicLong candidates) {
        if (!settings.enabled()) {
            candidates.set(0);
            return 0;
        }
        Timestamp cutoff = Timestamp.from(clock.instant().minus(settings.retention()));
        if (settings.dryRun()) {
            Long count = jdbc.queryForObject(
                    "SELECT count(*) FROM " + table + " WHERE " + predicate, Long.class, cutoff);
            long would = count == null ? 0 : count;
            candidates.set(would);
            log.info("retention dry run job={} candidates={} retention={} (nothing deleted)",
                    job, would, settings.retention());
            return (int) Math.min(Integer.MAX_VALUE, would);
        }
        candidates.set(0);
        int deleted = jdbc.update("DELETE FROM " + table + " WHERE id IN (SELECT id FROM " + table
                + " WHERE " + predicate + " ORDER BY " + order + " LIMIT ?)", cutoff, settings.batchSize());
        log.info("retention job={} deleted={} batchSize={} retention={}",
                job, deleted, settings.batchSize(), settings.retention());
        return deleted;
    }
}
