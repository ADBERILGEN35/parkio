package com.parkio.auth.infrastructure.lifecycle;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.parkio.auth.application.admin.AdminAuditDetails;
import com.parkio.auth.application.admin.AdminAuditTargets;
import com.parkio.auth.infrastructure.lifecycle.SignInDataRetentionJob.Settings;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.sql.Timestamp;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.core.NestedRuntimeException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** PRIV-001, "Admin audit log": what stays of the rows about a deleted account, on the real schema (all migrations). */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
class ErasedAccountAuditRetentionJobPostgresIT {

    private static final Instant NOW = Instant.parse("2026-07-14T12:00:00Z");
    private static final Clock CLOCK = Clock.fixed(NOW, ZoneOffset.UTC);
    private static final Duration PERIOD = Duration.ofDays(90);
    private static final Instant CUTOFF = NOW.minus(PERIOD);
    private static final Instant LONG_AGO = NOW.minus(Duration.ofDays(120));
    private static final String REASON = "typed about a person";
    private static final String CORRELATION = "request-1";
    private static final UUID SESSION = UUID.fromString("22222222-2222-2222-2222-222222222222");

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_erased_audit_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    private static DriverManagerDataSource dataSource;
    private static JdbcTemplate jdbc;

    /** Micrometer holds the source of a gauge weakly: without this, a job may be collected before its gauge is read. */
    private final List<ErasedAccountAuditRetentionJob> jobs = new ArrayList<>();

    private UUID admin;

    @BeforeAll
    static void migrateSchema() {
        dataSource = dataSource();
        Flyway.configure().dataSource(dataSource).load().migrate();
        jdbc = new JdbcTemplate(dataSource);
    }

    @BeforeEach
    void startWithOneAdmin() {
        jdbc.execute("TRUNCATE admin_audit_events, erased_user_tombstones, erasure_requests, auth_users CASCADE");
        admin = insertUser("ACTIVE");
    }

    @AfterEach
    void removeTheCrash() {
        jdbc.execute("DROP TRIGGER IF EXISTS crash_in_the_middle ON admin_audit_events");
    }

    @Test
    void aDryRunCountsAndChangesNothing() {
        UUID erased = erasedAccount(LONG_AGO);
        insertRow(admin, erased, LONG_AGO);
        insertRow(admin, erased, LONG_AGO);
        insertRow(admin, insertUser("ACTIVE"), LONG_AGO);
        List<Map<String, Object>> before = allRows();
        SimpleMeterRegistry meters = new SimpleMeterRegistry();

        assertThat(job(meters, true, true, 1).run()).isEqualTo(2);

        assertThat(allRows()).isEqualTo(before);
        assertThat(gauge(meters)).isEqualTo(2.0);
    }

    @Test
    void aSwitchedOffJobDoesNothing() {
        insertRow(admin, erasedAccount(LONG_AGO), LONG_AGO);
        List<Map<String, Object>> before = allRows();
        SimpleMeterRegistry meters = new SimpleMeterRegistry();

        assertThat(job(meters, false, false, 10).run()).isZero();
        assertThat(job(meters, false, true, 10).run()).isZero();

        assertThat(allRows()).isEqualTo(before);
        assertThat(gauge(meters)).isZero();
    }

    @Test
    void theRowStaysWithWhoDidWhatWhenAndTheResult() {
        UUID erased = erasedAccount(LONG_AGO);
        UUID row = insertRow(admin, "AuthUser", erased, LONG_AGO, REASON, CORRELATION, CORRELATION,
                "{\"role\":\"MODERATOR\",\"revokedCount\":3,\"sessionId\":\"" + SESSION
                        + "\",\"errorCode\":\"CONFLICT\",\"origin\":\"MODERATION\",\"caseId\":\"" + SESSION
                        + "\",\"caseReason\":\"ABUSE_REPORT\"}");
        SimpleMeterRegistry meters = new SimpleMeterRegistry();

        assertThat(job(meters, true, false, 10).run()).isEqualTo(1);

        Map<String, Object> after = row(row);
        assertThat(after)
                .containsEntry("actor_user_id", admin)
                .containsEntry("actor_roles", "ADMIN")
                .containsEntry("action_type", "ADMIN_USER_SUSPENDED")
                .containsEntry("target_resource_type", "AuthUser")
                .containsEntry("target_resource_id", erased)
                .containsEntry("occurred_at", Timestamp.from(LONG_AGO))
                .containsEntry("result", "SUCCESS")
                .containsEntry("reason", null)
                .containsEntry("correlation_id", null)
                .containsEntry("trace_id", null)
                .containsEntry("metadata_json",
                        "{\"role\":\"MODERATOR\",\"revokedCount\":3,\"errorCode\":\"CONFLICT\",\"origin\":\"MODERATION\"}");
        assertThat(gauge(meters)).isZero();
        assertThat(clearing(10).run()).isZero();
    }

    /** Each personal part alone is reason enough, and a row that holds none is not written again. */
    @Test
    void everyPersonalPartIsFoundOnItsOwn() {
        UUID erased = erasedAccount(LONG_AGO);
        List<UUID> personal = List.of(
                insertRow(admin, "AuthUser", erased, LONG_AGO, REASON, null, null, null),
                insertRow(admin, "AuthUser", erased, LONG_AGO, null, CORRELATION, null, null),
                insertRow(admin, "AuthUser", erased, LONG_AGO, null, null, CORRELATION, null),
                insertDetails(erased, "{\"sessionId\":\"" + SESSION + "\"}"),
                insertDetails(erased, "{\"role\":\"ADMIN\",\"caseId\":\"" + SESSION + "\"}"),
                insertDetails(erased, "{\"caseReason\":\"ABUSE_REPORT\",\"origin\":\"MODERATION\"}"),
                insertDetails(erased, "{\"email\":\"owner@example.test\"}"),
                insertDetails(erased, "{\"role\":\"a person's name\"}"),
                insertDetails(erased, "{\"note\":\"ADMIN\"}"),
                insertDetails(erased, "{\"role\":\"ADMIN\"} and a name"),
                insertDetails(erased, "a name and {\"role\":\"ADMIN\"}"),
                insertDetails(erased, "not json"),
                insertDetails(erased, ""));
        UUID nothingToClear = insertDetails(erased, "{\"role\":\"ADMIN\",\"errorCode\":\"CONFLICT\"}");
        UUID empty = insertDetails(erased, null);
        String untouched = physicalVersion(nothingToClear) + physicalVersion(empty);

        assertThat(clearing(100).run()).isEqualTo(personal.size());

        assertThat(personal).allSatisfy(id -> assertThat(row(id))
                .containsEntry("reason", null)
                .containsEntry("correlation_id", null)
                .containsEntry("trace_id", null));
        assertThat(personal.stream().map(id -> row(id).get("metadata_json")))
                .containsExactly(null, null, null, null, "{\"role\":\"ADMIN\"}", "{\"origin\":\"MODERATION\"}",
                        null, null, null, "{\"role\":\"ADMIN\"}", null, null, null);
        assertThat(physicalVersion(nothingToClear) + physicalVersion(empty)).isEqualTo(untouched);
        assertThat(clearing(100).run()).isZero();
    }

    @Test
    void thePeriodEndsExactlyAtItsEdge() {
        Instant justPast = CUTOFF.minus(1, ChronoUnit.MICROS);
        UUID erasedAtTheEdge = insertRow(admin, erasedAccount(CUTOFF), LONG_AGO);
        UUID erasedJustPastIt = insertRow(admin, erasedAccount(justPast), LONG_AGO);
        // An action on an account deleted long ago (a refused one is written too) has its own period.
        UUID longErased = erasedAccount(LONG_AGO);
        UUID writtenAtTheEdge = insertRow(admin, longErased, CUTOFF);
        UUID writtenJustPastIt = insertRow(admin, longErased, justPast);

        assertThat(clearing(100).run()).isEqualTo(2);

        assertThat(rowsWithAReason()).containsExactlyInAnyOrder(erasedAtTheEdge, writtenAtTheEdge);
        assertThat(row(erasedJustPastIt)).containsEntry("reason", null);
        assertThat(row(writtenJustPastIt)).containsEntry("reason", null);
    }

    @Test
    void rowsOfLivingAccountsAreNeverTouched() {
        for (String status : List.of("PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "BANNED")) {
            insertRow(admin, insertUser(status), LONG_AGO);
        }
        // A deletion that never finished, however old, and an account a restored backup brought back.
        for (String status : List.of("ERASURE_IN_PROGRESS", "ACTIVE")) {
            UUID account = insertUser(status);
            insertTombstone(account, LONG_AGO);
            insertRow(admin, account, LONG_AGO);
        }
        insertRow(admin, insertUser("ERASED"), LONG_AGO);
        UUID erasedAdmin = erasedAccount(LONG_AGO);
        insertRow(erasedAdmin, insertUser("ACTIVE"), LONG_AGO);
        insertRow(admin, UUID.randomUUID(), LONG_AGO);
        insertRow(admin, null, LONG_AGO);
        insertRow(admin, "RegistrationInvite", erasedAdmin, LONG_AGO, REASON, CORRELATION, CORRELATION, null);
        List<Map<String, Object>> before = allRows();
        assertThat(before).hasSize(11);

        assertThat(job(new SimpleMeterRegistry(), true, true, 100).run()).isZero();
        assertThat(clearing(100).run()).isZero();

        assertThat(allRows()).isEqualTo(before);
    }

    /** A restored backup brings the text back; the restore replay erases the account again under its first time. */
    @Test
    void anAccountDeletedTwiceOrRestoredIsTreatedByItsFirstDeletion() {
        UUID account = erasedAccount(LONG_AGO);
        insertErasureRequest(account, LONG_AGO);
        insertErasureRequest(account, NOW.minusSeconds(60));
        UUID row = insertRow(admin, account, LONG_AGO);
        assertThat(clearing(10).run()).isEqualTo(1);

        jdbc.update("UPDATE admin_audit_events SET reason = ? WHERE id = ?", REASON, row);
        jdbc.update("UPDATE auth_users SET status = 'ACTIVE' WHERE id = ?", account);
        assertThat(clearing(10).run()).isZero();
        assertThat(row(row)).containsEntry("reason", REASON);

        jdbc.update("UPDATE auth_users SET status = 'ERASED' WHERE id = ?", account);
        assertThat(clearing(10).run()).isEqualTo(1);
        assertThat(row(row)).containsEntry("reason", null);
    }

    @Test
    void aSecondInstanceSkipsTheRowsTheFirstHoldsAndNothingElseWaits() {
        UUID erased = erasedAccount(LONG_AGO);
        for (int i = 0; i < 5; i++) {
            insertRow(admin, erased, LONG_AGO);
        }

        new TransactionTemplate(new DataSourceTransactionManager(dataSource)).executeWithoutResult(tx -> {
            // The job joins this transaction, so its first batch stays uncommitted, as in a run that is not done.
            assertThat(clearing(2).run()).isEqualTo(2);

            // The second instance and everybody else come from connections of their own, and may not wait.
            onAnotherConnection(other -> {
                assertThat(clearing(other, 100).run()).isEqualTo(3);
                other.update("UPDATE auth_users SET updated_at = now(), version = version + 1");
                other.update("UPDATE erased_user_tombstones SET erased_at = erased_at");
                other.update("""
                        INSERT INTO admin_audit_events (id, occurred_at, actor_user_id, actor_roles, action_type,
                                                        target_resource_type, target_resource_id, result)
                        VALUES (gen_random_uuid(), now(), ?, 'ADMIN', 'ADMIN_USER_SUSPENDED', 'AuthUser', ?, 'FAILURE')
                        """, admin, erased);
            });
        });

        assertThat(rowsWithAReason()).isEmpty();
        assertThat(clearing(100).run()).isZero();
    }

    /** A row is held from the moment it is read, or two instances would take the same rows and wait for each other. */
    @Test
    void theBatchStaysHeldBetweenReadingAndClearingIt() {
        UUID erased = erasedAccount(LONG_AGO);
        for (int i = 0; i < 5; i++) {
            insertRow(admin, erased, LONG_AGO);
        }
        List<Long> clearedByTheSecond = new ArrayList<>();
        JdbcTemplate withASecondInstanceInBetween = new JdbcTemplate(dataSource) {
            @Override
            public int[] batchUpdate(String sql, List<? extends Object[]> batchArgs) {
                onAnotherConnection(other -> clearedByTheSecond.add(clearing(other, 100).run()));
                return super.batchUpdate(sql, batchArgs);
            }
        };

        assertThat(clearing(withASecondInstanceInBetween, 2).run()).isEqualTo(2);

        assertThat(clearedByTheSecond).containsExactly(3L);
        assertThat(rowsWithAReason()).isEmpty();
    }

    /** The connection dies while the second batch is written: the first stays done, the second is whole again. */
    @Test
    void aCrashInTheMiddleLeavesNoRowHalfDoneAndARestartFinishes() {
        UUID erased = erasedAccount(LONG_AGO);
        List<UUID> rows = new ArrayList<>();
        for (int i = 0; i < 6; i++) {
            rows.add(insertRow(admin, erased, LONG_AGO));
        }
        assertThat(clearing(2).run()).isEqualTo(2);
        List<Map<String, Object>> afterTheFirstBatch = allRows();
        jdbc.execute("""
                CREATE OR REPLACE FUNCTION die_on_the_second_row() RETURNS trigger AS $$
                BEGIN
                    IF current_setting('parkio.rows_seen', true) = '1' THEN
                        PERFORM pg_terminate_backend(pg_backend_pid());
                    END IF;
                    PERFORM set_config('parkio.rows_seen', '1', true);
                    RETURN NEW;
                END
                $$ LANGUAGE plpgsql
                """);
        jdbc.execute("CREATE TRIGGER crash_in_the_middle BEFORE UPDATE ON admin_audit_events"
                + " FOR EACH ROW EXECUTE FUNCTION die_on_the_second_row()");

        assertThatThrownBy(() -> clearing(3).run()).isInstanceOf(NestedRuntimeException.class);

        assertThat(allRows()).isEqualTo(afterTheFirstBatch);
        jdbc.execute("DROP TRIGGER crash_in_the_middle ON admin_audit_events");
        assertThat(clearing(3).run()).isEqualTo(3);
        assertThat(clearing(3).run()).isEqualTo(1);
        assertThat(clearing(3).run()).isZero();
        assertThat(rowsWithAReason()).isEmpty();
    }

    /** 60,000 rows about 400 accounts: 0.25 % each, three of them deleted. */
    @Test
    void aLargeLogIsReadThroughItsIndexAndClearedBatchByBatch() {
        jdbc.update("""
                INSERT INTO auth_users (id, email, password_hash, status, email_verified)
                SELECT gen_random_uuid(), 'large-' || n || '@example.test', 'synthetic-hash',
                       CASE WHEN n <= 3 THEN 'ERASED' ELSE 'ACTIVE' END, true
                  FROM generate_series(1, 400) n
                """);
        jdbc.update("INSERT INTO erased_user_tombstones SELECT id, ? FROM auth_users WHERE status = 'ERASED'",
                Timestamp.from(LONG_AGO));
        jdbc.update("""
                INSERT INTO admin_audit_events (id, occurred_at, actor_user_id, actor_roles, action_type,
                                                target_resource_type, target_resource_id, result, reason,
                                                correlation_id, trace_id, metadata_json)
                SELECT gen_random_uuid(), CAST(? AS timestamptz) - n * interval '1 minute', ?, 'ADMIN',
                       'ADMIN_USER_SUSPENDED', 'AuthUser', u.id, 'SUCCESS', 'typed about a person', 'request-1',
                       'request-1', '{"revokedCount":1}'
                  FROM (SELECT id FROM auth_users WHERE email LIKE 'large-%') u, generate_series(1, 150) n
                """, Timestamp.from(LONG_AGO), admin);
        jdbc.execute("ANALYZE admin_audit_events, auth_users, erased_user_tombstones");

        for (String query : List.of(ErasedAccountAuditRetentionJob.COUNT + " LIMIT ?",
                ErasedAccountAuditRetentionJob.SELECT_BATCH)) {
            String plan = String.join("\n", jdbc.queryForList("EXPLAIN " + query, String.class,
                    AdminAuditTargets.AUTH_USER, Timestamp.from(CUTOFF), Timestamp.from(CUTOFF),
                    ErasedAccountAuditRetentionJob.KEPT_DETAILS, 200));
            assertThat(plan).contains("idx_admin_audit_events_target")
                    .doesNotContain("Seq Scan on admin_audit_events");
        }

        assertThat(job(new SimpleMeterRegistry(), true, true, 200).run()).isEqualTo(450);
        assertThat(clearing(200).run()).isEqualTo(200);
        assertThat(clearing(200).run()).isEqualTo(200);
        assertThat(clearing(200).run()).isEqualTo(50);
        assertThat(clearing(200).run()).isZero();
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM admin_audit_events a JOIN auth_users u ON u.id = a.target_resource_id
                 WHERE (a.reason IS NULL) <> (u.status = 'ERASED')
                """, Long.class)).isZero();
    }

    /** What the job writes back must be what its query leaves alone, or it would write the same rows for ever. */
    @Test
    void theKeptDetailsAreTheOnesTheQueryAccepts() {
        AdminAuditDetails everyField = new AdminAuditDetails(
                "ADMIN", 3, SESSION, "CONFLICT", "MODERATION", SESSION, "ABUSE_REPORT");

        assertThat(everyField.toJson()).doesNotMatch(ErasedAccountAuditRetentionJob.KEPT_DETAILS);
        assertThat(everyField.withoutPersonalParts().toJson()).matches(ErasedAccountAuditRetentionJob.KEPT_DETAILS);
    }

    private ErasedAccountAuditRetentionJob clearing(int batchSize) {
        return job(new SimpleMeterRegistry(), true, false, batchSize);
    }

    private static ErasedAccountAuditRetentionJob clearing(JdbcTemplate template, int batchSize) {
        return new ErasedAccountAuditRetentionJob(template, transactionsOf(template), CLOCK,
                new SimpleMeterRegistry(), new Settings(true, false, PERIOD, batchSize));
    }

    private ErasedAccountAuditRetentionJob job(SimpleMeterRegistry meters, boolean enabled, boolean dryRun,
                                               int batchSize) {
        ErasedAccountAuditRetentionJob job = new ErasedAccountAuditRetentionJob(jdbc, transactionsOf(jdbc), CLOCK,
                meters, new Settings(enabled, dryRun, PERIOD, batchSize));
        jobs.add(job);
        return job;
    }

    private static DataSourceTransactionManager transactionsOf(JdbcTemplate template) {
        return new DataSourceTransactionManager(template.getDataSource());
    }

    private static DriverManagerDataSource dataSource() {
        return new DriverManagerDataSource(POSTGRES.getJdbcUrl(), POSTGRES.getUsername(), POSTGRES.getPassword());
    }

    /** Runs on another thread, so outside the caller's transaction; a lock it would have to wait for is an error. */
    private static void onAnotherConnection(Consumer<JdbcTemplate> work) {
        DriverManagerDataSource own = dataSource();
        own.setUrl(own.getUrl() + (own.getUrl().contains("?") ? "&" : "?") + "options=-c%20lock_timeout=2s");
        CompletableFuture.runAsync(() -> work.accept(new JdbcTemplate(own)))
                .orTimeout(30, TimeUnit.SECONDS)
                .join();
    }

    private static double gauge(SimpleMeterRegistry meters) {
        return meters.get("parkio.auth.erased_account_audit_retention.dry_run_candidates").gauge().value();
    }

    private static List<Map<String, Object>> allRows() {
        return jdbc.queryForList("SELECT * FROM admin_audit_events ORDER BY id");
    }

    private static Map<String, Object> row(UUID id) {
        return jdbc.queryForMap("SELECT * FROM admin_audit_events WHERE id = ?", id);
    }

    private static List<UUID> rowsWithAReason() {
        return jdbc.queryForList("SELECT id FROM admin_audit_events WHERE reason IS NOT NULL", UUID.class);
    }

    private static String physicalVersion(UUID id) {
        return jdbc.queryForObject("SELECT xmin::text FROM admin_audit_events WHERE id = ?", String.class, id);
    }

    private static UUID erasedAccount(Instant erasedAt) {
        UUID id = insertUser("ERASED");
        insertTombstone(id, erasedAt);
        return id;
    }

    private static UUID insertUser(String status) {
        UUID id = UUID.randomUUID();
        jdbc.update("INSERT INTO auth_users (id, email, password_hash, status, email_verified)"
                + " VALUES (?, ?, 'synthetic-hash', ?, true)", id, "audit-" + id + "@example.test", status);
        return id;
    }

    private static void insertTombstone(UUID account, Instant erasedAt) {
        jdbc.update("INSERT INTO erased_user_tombstones (auth_user_id, erased_at) VALUES (?, ?)",
                account, Timestamp.from(erasedAt));
    }

    private static void insertErasureRequest(UUID account, Instant requestedAt) {
        jdbc.update("INSERT INTO erasure_requests (id, auth_user_id, status, requested_at, completed_at)"
                + " VALUES (?, ?, 'COMPLETE', ?, ?)", UUID.randomUUID(), account, Timestamp.from(requestedAt),
                Timestamp.from(requestedAt));
    }

    private static UUID insertRow(UUID actor, UUID target, Instant occurredAt) {
        return insertRow(actor, "AuthUser", target, occurredAt, REASON, CORRELATION, CORRELATION,
                "{\"revokedCount\":1}");
    }

    private UUID insertDetails(UUID target, String metadataJson) {
        return insertRow(admin, "AuthUser", target, LONG_AGO, null, null, null, metadataJson);
    }

    private static UUID insertRow(UUID actor, String targetType, UUID target, Instant occurredAt, String reason,
                                  String correlationId, String traceId, String metadataJson) {
        UUID id = UUID.randomUUID();
        jdbc.update("""
                INSERT INTO admin_audit_events (id, occurred_at, actor_user_id, actor_roles, action_type,
                                                target_resource_type, target_resource_id, result, reason,
                                                correlation_id, trace_id, metadata_json)
                VALUES (?, ?, ?, 'ADMIN', 'ADMIN_USER_SUSPENDED', ?, ?, 'SUCCESS', ?, ?, ?, ?)
                """, id, Timestamp.from(occurredAt), actor, targetType, target, reason, correlationId, traceId,
                metadataJson);
        return id;
    }
}
