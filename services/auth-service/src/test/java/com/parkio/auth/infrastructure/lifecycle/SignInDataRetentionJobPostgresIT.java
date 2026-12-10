package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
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

/** D-P21 / C21: the sign-in data clean-up on the real schema (all migrations). */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class SignInDataRetentionJobPostgresIT {

    private static final Instant NOW = Instant.parse("2026-07-14T12:00:00Z");
    private static final Duration PERIOD = Duration.ofDays(30);

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_sign_in_retention_it")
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
    void clearRows() {
        jdbc.update("DELETE FROM password_reset_tokens");
        jdbc.update("DELETE FROM registration_invites");
    }

    @Test
    void theDefaultDryRunDeletesNothingAndReportsTheCount() {
        UUID user = insertUser("ACTIVE", true);
        insertResetToken(user, NOW.minus(Duration.ofDays(40)), NOW.minus(Duration.ofDays(41)));
        insertResetToken(user, NOW.minus(Duration.ofDays(35)), null);
        insertResetToken(user, NOW.minus(Duration.ofDays(29)), null);
        insertInvite(NOW.minus(Duration.ofDays(31)), null, null);
        SimpleMeterRegistry meters = new SimpleMeterRegistry();
        SignInDataRetentionJob job = job(meters, true, 1000);

        job.cleanup();

        assertThat(count("password_reset_tokens")).isEqualTo(3);
        assertThat(count("registration_invites")).isEqualTo(1);
        assertThat(meters.get("parkio.auth.password_reset_token_retention.dry_run_candidates").gauge().value())
                .isEqualTo(2.0);
        assertThat(meters.get("parkio.auth.registration_invite_retention.dry_run_candidates").gauge().value())
                .isEqualTo(1.0);
        assertThat(job.cleanupPasswordResetTokens()).isEqualTo(2);
        assertThat(count("password_reset_tokens")).isEqualTo(3);
    }

    @Test
    void aRealRunDeletesOneBatchOldestFirstAndARestartContinues() {
        UUID user = insertUser("ACTIVE", true);
        UUID oldest = insertResetToken(user, NOW.minus(Duration.ofDays(40)), NOW.minus(Duration.ofDays(41)));
        UUID old = insertResetToken(user, NOW.minus(Duration.ofDays(35)), null);
        UUID recent = insertResetToken(user, NOW.minus(Duration.ofDays(29)), NOW.minus(Duration.ofDays(29)));
        UUID live = insertResetToken(user, NOW.plus(Duration.ofMinutes(30)), null);

        assertThat(job(new SimpleMeterRegistry(), false, 1).cleanupPasswordResetTokens()).isEqualTo(1);
        assertThat(ids("password_reset_tokens")).doesNotContain(oldest).contains(old, recent, live);

        // A new instance (a restart) continues where the last run stopped, and a run with nothing left is a no-op.
        SignInDataRetentionJob restarted = job(new SimpleMeterRegistry(), false, 1);
        assertThat(restarted.cleanupPasswordResetTokens()).isEqualTo(1);
        assertThat(restarted.cleanupPasswordResetTokens()).isZero();
        assertThat(ids("password_reset_tokens")).containsExactlyInAnyOrder(recent, live);
    }

    @Test
    void onlyInvitationsThatWereNeverUsedAreDeleted() {
        UUID pending = insertUser("PENDING_VERIFICATION", false);
        UUID verified = insertUser("ACTIVE", true);
        UUID neverUsed = insertInvite(NOW.minus(Duration.ofDays(31)), null, null);
        UUID spent = insertInvite(NOW.minus(Duration.ofDays(31)), NOW.minus(Duration.ofDays(40)), verified);
        UUID spentBeforeReservations = insertInvite(NOW.minus(Duration.ofDays(60)), NOW.minus(Duration.ofDays(70)),
                null);
        UUID heldByPending = insertInvite(NOW.minus(Duration.ofDays(31)), null, pending);
        UUID recentlyExpired = insertInvite(NOW.minus(Duration.ofDays(29)), null, null);

        int deleted = job(new SimpleMeterRegistry(), false, 10).cleanupRegistrationInvites();

        assertThat(deleted).isEqualTo(1);
        assertThat(ids("registration_invites"))
                .containsExactlyInAnyOrder(spent, spentBeforeReservations, heldByPending, recentlyExpired)
                .doesNotContain(neverUsed);
    }

    @Test
    void aSwitchedOffJobDoesNothing() {
        UUID user = insertUser("ACTIVE", true);
        insertResetToken(user, NOW.minus(Duration.ofDays(40)), null);
        SignInDataRetentionJob off = new SignInDataRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC),
                new SimpleMeterRegistry(), new SignInDataRetentionJob.Settings(false, false, PERIOD, 10),
                new SignInDataRetentionJob.Settings(false, false, PERIOD, 10));

        off.cleanup();

        assertThat(count("password_reset_tokens")).isEqualTo(1);
    }

    private SignInDataRetentionJob job(SimpleMeterRegistry meters, boolean dryRun, int batchSize) {
        return new SignInDataRetentionJob(jdbc, Clock.fixed(NOW, ZoneOffset.UTC), meters,
                new SignInDataRetentionJob.Settings(true, dryRun, PERIOD, batchSize),
                new SignInDataRetentionJob.Settings(true, dryRun, PERIOD, batchSize));
    }

    private int count(String table) {
        Integer n = jdbc.queryForObject("SELECT count(*) FROM " + table, Integer.class);
        return n == null ? 0 : n;
    }

    private java.util.List<UUID> ids(String table) {
        return jdbc.queryForList("SELECT id FROM " + table, UUID.class);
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
}
