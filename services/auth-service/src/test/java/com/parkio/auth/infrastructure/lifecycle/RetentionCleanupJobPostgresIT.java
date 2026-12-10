package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.util.List;
import java.util.UUID;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class RetentionCleanupJobPostgresIT {

    private static final Instant NOW = Instant.parse("2026-07-14T12:00:00Z");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_retention_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    private static JdbcTemplate jdbc;

    @BeforeAll
    static void migrateSchema() {
        DriverManagerDataSource dataSource = new DriverManagerDataSource(
                POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @BeforeEach
    void clearTransportRows() {
        jdbc.update("DELETE FROM inbox_events");
        jdbc.update("DELETE FROM outbox_events");
    }

    @Test
    void outboxCleanupBindsCutoffAgainstTimestamptzAndPreservesProtectedRowsAndBatchLimit() {
        assertColumnIsTimestamptz("outbox_events", "created_at");
        UUID oldestPublished = insertOutbox(true, false, NOW.minus(Duration.ofDays(10)));
        UUID secondOldPublished = insertOutbox(true, false, NOW.minus(Duration.ofDays(9)));
        UUID thirdOldPublished = insertOutbox(true, false, NOW.minus(Duration.ofDays(8)));
        UUID recentPublished = insertOutbox(true, false, NOW.minus(Duration.ofDays(6)));
        UUID oldUnpublished = insertOutbox(false, false, NOW.minus(Duration.ofDays(10)));
        UUID openDeadLetter = insertOutbox(false, true, NOW.minus(Duration.ofDays(10)));

        int deleted = job(2).cleanupOutbox();

        assertThat(deleted).isEqualTo(2);
        assertThat(outboxIds())
                .containsExactlyInAnyOrder(
                        thirdOldPublished, recentPublished, oldUnpublished, openDeadLetter)
                .doesNotContain(oldestPublished, secondOldPublished);
    }

    @Test
    void inboxCleanupBindsCutoffAgainstTimestamptzAndRetainsRecentRowsAndHonorsBatchLimit() {
        assertColumnIsTimestamptz("inbox_events", "processed_at");
        UUID oldest = insertInbox(NOW.minus(Duration.ofDays(32)));
        UUID secondOldest = insertInbox(NOW.minus(Duration.ofDays(31)));
        UUID recent = insertInbox(NOW.minus(Duration.ofDays(29)));

        int deleted = job(1).cleanupInbox();

        assertThat(deleted).isEqualTo(1);
        assertThat(inboxIds()).containsExactlyInAnyOrder(secondOldest, recent).doesNotContain(oldest);
    }

    @Test
    void refreshTokensLongExpiredAreDeletedAndTheirLiveSuccessorsKept() {
        UUID user = UUID.randomUUID();
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status) VALUES (?, ?, 'synthetic-hash', 'ACTIVE')",
                user, "retention-" + user + "@example.test");
        UUID family = UUID.randomUUID();
        UUID longExpired = insertRefreshToken(user, family, null, NOW.minus(Duration.ofDays(31)), true);
        UUID liveSuccessor = insertRefreshToken(user, family, longExpired, NOW.plus(Duration.ofDays(20)), false);
        UUID recentlyExpired = insertRefreshToken(user, UUID.randomUUID(), null, NOW.minus(Duration.ofDays(29)), false);
        UUID revokedNotExpired = insertRefreshToken(user, UUID.randomUUID(), null, NOW.plus(Duration.ofDays(1)), true);
        UUID alsoLongExpired = insertRefreshToken(user, UUID.randomUUID(), null, NOW.minus(Duration.ofDays(40)), false);

        int deleted = job(1).cleanupRefreshTokens();

        assertThat(deleted).isEqualTo(2);
        assertThat(jdbc.queryForList("SELECT id FROM refresh_tokens WHERE user_id = ?", UUID.class, user))
                .containsExactlyInAnyOrder(liveSuccessor, recentlyExpired, revokedNotExpired)
                .doesNotContain(longExpired, alsoLongExpired);
        assertThat(jdbc.queryForObject("SELECT parent_token_id FROM refresh_tokens WHERE id = ?", UUID.class,
                liveSuccessor)).isNull();
        // A rotation that read the successor before the purge must fail its version check, not write the link
        // back to a deleted row.
        assertThat(jdbc.queryForObject("SELECT version FROM refresh_tokens WHERE id = ?", Long.class,
                liveSuccessor)).isEqualTo(1L);
    }

    private UUID insertRefreshToken(UUID user, UUID family, UUID parent, Instant expiresAt, boolean revoked) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO refresh_tokens (
                    id, user_id, token_hash, expires_at, revoked, token_family_id, parent_token_id, family_started_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """, id, user, "hash-" + id, Timestamp.from(expiresAt), revoked, family, parent,
                Timestamp.from(NOW.minus(Duration.ofDays(60))));
        return id;
    }

    private RetentionCleanupJob job(int batchSize) {
        return new RetentionCleanupJob(
                jdbc, Clock.fixed(NOW, ZoneOffset.UTC), true, true,
                Duration.ofDays(7), Duration.ofDays(30), batchSize, true, Duration.ofDays(30),
                true, Duration.ofDays(30), true, Duration.ofDays(30));
    }

    /** AUTHAPI-14: reset links are deleted 30 days after they expired, oldest first, one batch per run. */
    @Test
    void resetLinksLongExpiredAreDeletedInBatches() {
        UUID user = insertUser("ACTIVE", true);
        UUID oldest = insertResetToken(user, NOW.minus(Duration.ofDays(40)), NOW.minus(Duration.ofDays(41)));
        UUID old = insertResetToken(user, NOW.minus(Duration.ofDays(35)), null);
        UUID recent = insertResetToken(user, NOW.minus(Duration.ofDays(29)), NOW.minus(Duration.ofDays(29)));
        UUID live = insertResetToken(user, NOW.plus(Duration.ofMinutes(30)), null);

        assertThat(job(1).cleanupPasswordResetTokens()).isEqualTo(1);
        assertThat(job(10).cleanupPasswordResetTokens()).isEqualTo(1);

        assertThat(jdbc.queryForList("SELECT id FROM password_reset_tokens WHERE user_id = ?", UUID.class, user))
                .containsExactlyInAnyOrder(recent, live)
                .doesNotContain(oldest, old);
    }

    /**
     * AUTHINF-05: expired invites are deleted 30 days after expiry, spent or not; an unspent one reserved for an
     * account that has not verified its address is kept (D-D4: it verifies by spending it).
     */
    @Test
    void expiredInvitesAreDeletedExceptOneAnUnverifiedAccountStillHolds() {
        jdbc.update("DELETE FROM registration_invites");
        UUID pending = insertUser("PENDING_VERIFICATION", false);
        UUID verified = insertUser("ACTIVE", true);
        UUID unused = insertInvite(NOW.minus(Duration.ofDays(31)), null, null);
        UUID spent = insertInvite(NOW.minus(Duration.ofDays(31)), NOW.minus(Duration.ofDays(40)), verified);
        UUID heldByPending = insertInvite(NOW.minus(Duration.ofDays(31)), null, pending);
        UUID heldByVerified = insertInvite(NOW.minus(Duration.ofDays(31)), null, verified);
        UUID recentlyExpired = insertInvite(NOW.minus(Duration.ofDays(29)), null, null);

        int deleted = job(10).cleanupRegistrationInvites();

        assertThat(deleted).isEqualTo(3);
        assertThat(jdbc.queryForList("SELECT id FROM registration_invites", UUID.class))
                .containsExactlyInAnyOrder(heldByPending, recentlyExpired)
                .doesNotContain(unused, spent, heldByVerified);
    }

    private UUID insertUser(String status, boolean verified) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status, email_verified)"
                        + " VALUES (?, ?, 'synthetic-hash', ?, ?)",
                id, "retention-" + id + "@example.test", status, verified);
        return id;
    }

    private UUID insertResetToken(UUID user, Instant expiresAt, Instant consumedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, consumed_at, created_at)"
                        + " VALUES (?, ?, ?, ?, ?, ?)",
                id, user, "reset-hash-" + id, Timestamp.from(expiresAt),
                consumedAt == null ? null : Timestamp.from(consumedAt), Timestamp.from(expiresAt.minusSeconds(3600)));
        return id;
    }

    private UUID insertInvite(Instant expiresAt, Instant consumedAt, UUID reservedBy) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO registration_invites (id, token_hash, expires_at, consumed_at, created_at,"
                        + " created_by, reserved_by_user_id) VALUES (?, ?, ?, ?, ?, 'retention-test', ?)",
                id, "invite-hash-" + id, Timestamp.from(expiresAt),
                consumedAt == null ? null : Timestamp.from(consumedAt),
                Timestamp.from(expiresAt.minus(Duration.ofDays(7))), reservedBy);
        return id;
    }

    private UUID insertOutbox(boolean published, boolean deadLettered, Instant createdAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO outbox_events (
                    id, aggregate_type, aggregate_id, event_type, payload,
                    occurred_at, published, created_at, dead_lettered
                ) VALUES (?, 'AuthUser', ?, 'RetentionTest', '{}', ?, ?, ?, ?)
                """, id, UUID.randomUUID(), Timestamp.from(createdAt), published,
                Timestamp.from(createdAt), deadLettered);
        return id;
    }

    private UUID insertInbox(Instant processedAt) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO inbox_events (id, event_type, processed_at) VALUES (?, ?, ?)",
                id, "RetentionTest", Timestamp.from(processedAt));
        return id;
    }

    private void assertColumnIsTimestamptz(String table, String column) {
        String dataType = jdbc.queryForObject("""
                SELECT data_type
                FROM information_schema.columns
                WHERE table_schema = current_schema() AND table_name = ? AND column_name = ?
                """, String.class, table, column);
        assertThat(dataType).isEqualTo("timestamp with time zone");
    }

    private List<UUID> outboxIds() {
        return jdbc.query("SELECT id FROM outbox_events",
                (rs, rowNum) -> rs.getObject("id", UUID.class));
    }

    private List<UUID> inboxIds() {
        return jdbc.query("SELECT id FROM inbox_events",
                (rs, rowNum) -> rs.getObject("id", UUID.class));
    }
}
