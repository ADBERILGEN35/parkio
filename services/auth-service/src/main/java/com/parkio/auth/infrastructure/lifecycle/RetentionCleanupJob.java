package com.parkio.auth.infrastructure.lifecycle;

import com.parkio.auth.infrastructure.recovery.RecoveryReplayLaunch;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Collections;
import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

@Component
@EnableScheduling
// Not in the recovery-replay command context (PR #295 review B5): retention deletes outbox and
// inbox rows of the restored copy.
@Profile("!" + RecoveryReplayLaunch.PROFILE)
public class RetentionCleanupJob {
    private final JdbcTemplate jdbc;
    private final Clock clock;
    private final boolean outboxEnabled;
    private final boolean inboxEnabled;
    private final Duration outboxRetention;
    private final Duration inboxRetention;
    private final int batchSize;
    private final boolean refreshTokensEnabled;
    private final Duration refreshTokenRetention;

    /** At most this many batches of refresh tokens per run, so one run cannot hold the scheduler for long. */
    static final int MAX_REFRESH_TOKEN_BATCHES = 100;

    public RetentionCleanupJob(
            JdbcTemplate jdbc, Clock clock,
            @Value("${parkio.lifecycle.retention.outbox-enabled:true}") boolean outboxEnabled,
            @Value("${parkio.lifecycle.retention.inbox-enabled:true}") boolean inboxEnabled,
            @Value("${parkio.lifecycle.retention.outbox-retention:P7D}") Duration outboxRetention,
            @Value("${parkio.lifecycle.retention.inbox-retention:P30D}") Duration inboxRetention,
            @Value("${parkio.lifecycle.retention.batch-size:1000}") int batchSize,
            @Value("${parkio.lifecycle.retention.refresh-token-enabled:true}") boolean refreshTokensEnabled,
            @Value("${parkio.lifecycle.retention.refresh-token-retention:P30D}") Duration refreshTokenRetention) {
        this.jdbc = jdbc;
        this.clock = clock;
        this.outboxEnabled = outboxEnabled;
        this.inboxEnabled = inboxEnabled;
        this.outboxRetention = outboxRetention;
        this.inboxRetention = inboxRetention;
        this.batchSize = batchSize;
        this.refreshTokensEnabled = refreshTokensEnabled;
        this.refreshTokenRetention = refreshTokenRetention;
    }

    @Scheduled(fixedDelayString = "${parkio.lifecycle.retention.fixed-delay-ms:3600000}")
    public void cleanup() {
        cleanupOutbox();
        cleanupInbox();
        cleanupRefreshTokens();
    }

    /**
     * Deletes refresh tokens that expired more than the retention ago. An expired token is refused before any
     * reuse check, so nothing depends on it any more; every login and every rotation adds a row, so without this
     * the table only grows. A revoked token that has not expired is kept: presenting it is still recognised.
     */
    public int cleanupRefreshTokens() {
        if (!refreshTokensEnabled) return 0;
        Timestamp cutoff = Timestamp.from(clock.instant().minus(refreshTokenRetention));
        int deleted = 0;
        for (int batch = 0; batch < MAX_REFRESH_TOKEN_BATCHES; batch++) {
            List<UUID> ids = jdbc.queryForList(
                    "SELECT id FROM refresh_tokens WHERE expires_at < ? ORDER BY expires_at LIMIT ?",
                    UUID.class, cutoff, batchSize);
            if (ids.isEmpty()) break;
            String in = String.join(",", Collections.nCopies(ids.size(), "?"));
            // The successor of an expired token may still be in use; its link is dropped, or the foreign key
            // would refuse the delete. Its version moves on, so a rotation that read it before cannot write
            // the old link back: that rotation fails its version check instead.
            jdbc.update("UPDATE refresh_tokens SET parent_token_id = NULL, version = version + 1"
                    + " WHERE parent_token_id IN (" + in + ")", ids.toArray());
            deleted += jdbc.update("DELETE FROM refresh_tokens WHERE id IN (" + in + ")", ids.toArray());
            if (ids.size() < batchSize) break;
        }
        return deleted;
    }

    public int cleanupOutbox() {
        if (!outboxEnabled) return 0;
        Instant cutoff = clock.instant().minus(outboxRetention);
        return jdbc.update("""
                DELETE FROM outbox_events WHERE id IN (
                    SELECT id FROM outbox_events
                    WHERE published = true AND created_at < ?
                    ORDER BY created_at LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }

    public int cleanupInbox() {
        if (!inboxEnabled) return 0;
        Instant cutoff = clock.instant().minus(inboxRetention);
        return jdbc.update("""
                DELETE FROM inbox_events WHERE id IN (
                    SELECT id FROM inbox_events
                    WHERE processed_at < ?
                    ORDER BY processed_at LIMIT ?
                )
                """, Timestamp.from(cutoff), batchSize);
    }
}
