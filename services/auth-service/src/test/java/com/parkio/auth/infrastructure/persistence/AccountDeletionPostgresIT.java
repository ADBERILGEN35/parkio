package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.verify;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.AccountErasureApplicationService.OperatorDeletion;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.admin.AdminApplicationService;
import com.parkio.auth.application.admin.OperatorAccountDeletionService;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.time.Duration;
import java.time.Instant;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** Who may delete an account, and what a request holds and leaves behind, on PostgreSQL. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class AccountDeletionPostgresIT {

    private static final String PASSWORD = "Testtest-testtest-1A";  // policy-valid, low-entropy test value

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_account_deletion_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configure(DynamicPropertyRegistry registry) {
        registry.add("spring.datasource.url", POSTGRES::getJdbcUrl);
        registry.add("spring.datasource.username", POSTGRES::getUsername);
        registry.add("spring.datasource.password", POSTGRES::getPassword);
        registry.add("spring.datasource.driver-class-name", POSTGRES::getDriverClassName);
        registry.add("spring.jpa.hibernate.ddl-auto", () -> "validate");
        registry.add("spring.flyway.enabled", () -> "true");
        registry.add("spring.kafka.listener.auto-startup", () -> "false");
        registry.add("parkio.kafka.provision-topics", () -> "false");
        registry.add("parkio.kafka.relay.enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.outbox-enabled", () -> "false");
        registry.add("parkio.lifecycle.retention.inbox-enabled", () -> "false");
        registry.add("management.tracing.export.enabled", () -> "false");
        registry.add("parkio.privacy.account-erasure.enabled", () -> "true");
    }

    @Autowired private AccountErasureApplicationService erasure;
    @Autowired private OperatorAccountDeletionService operator;
    @Autowired private AdminApplicationService admin;
    @Autowired private AuthUserRepository users;
    @Autowired private RoleJpaRepository roles;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoSpyBean private PasswordHasher passwordHasher;
    @MockitoSpyBean private RefreshTokenRepository refreshTokens;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);

    @BeforeEach
    void nobodyIsSuperAdmin() {
        jdbc.update("DELETE FROM auth_user_roles WHERE role_id = (SELECT id FROM roles WHERE name = 'SUPER_ADMIN')");
    }

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
    }

    /** AU-3: as with a suspension or a role change; nobody could give the role to anyone afterwards. */
    @Test
    void theLastActiveSuperAdminCannotDeleteTheirAccount() {
        AuthUser last = seed(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE);
        seed(RoleName.SUPER_ADMIN, AuthUserStatus.SUSPENDED);

        assertRefused(AuthErrorCode.LAST_SUPER_ADMIN, () -> erasure.requestDeletion(last.id(), PASSWORD));

        assertUntouched(last);
    }

    /** The first deletion is parked after its check, before it commits; the second runs meanwhile. */
    @Test
    void twoSuperAdminsWhoDeleteTheirAccountsAtOnceLeaveOneActive() throws Exception {
        AuthUser first = seed(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE);
        AuthUser second = seed(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE);
        Gate revoking = new Gate();
        doAnswer(invocation -> {
            revoking.pass();
            return invocation.callRealMethod();
        }).when(refreshTokens).revokeAllActiveForUser(any(), any(), any());

        Future<?> a = threads.submit(() -> erasure.requestDeletion(first.id(), PASSWORD));
        assertThat(revoking.reached.await(20, TimeUnit.SECONDS)).isTrue();
        Future<?> b = threads.submit(() -> erasure.requestDeletion(second.id(), PASSWORD));
        try {
            b.get(1500, TimeUnit.MILLISECONDS);
        } catch (TimeoutException | ExecutionException waitingOrRefused) {
            // With the lock it waits for the first deletion; its outcome is checked below.
        }
        revoking.open.countDown();

        List<Throwable> outcomes = Arrays.asList(outcome(a), outcome(b));
        assertThat(outcomes).filteredOn(error -> error == null).hasSize(1);
        assertThat(outcomes).filteredOn(error -> error instanceof AuthException auth
                && auth.errorCode() == AuthErrorCode.LAST_SUPER_ADMIN).hasSize(1);
        assertThat(users.countByRoleAndStatus(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE)).isEqualTo(1);
    }

    /** AU-3: a deleted holder keeps the role, so the bootstrap of a new one must not count it. */
    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"ERASURE_IN_PROGRESS", "ERASED"})
    void aDeletedSuperAdminDoesNotStopTheBootstrapOfANewOne(AuthUserStatus deleted) {
        seed(RoleName.SUPER_ADMIN, deleted);
        AuthUser successor = seed(RoleName.USER, AuthUserStatus.ACTIVE);

        admin.bootstrapSuperAdmin(successor.email());

        assertThat(users.findById(successor.id()).orElseThrow().hasRole(RoleName.SUPER_ADMIN)).isTrue();
    }

    @Test
    void aSuspendedSuperAdminStillStopsTheBootstrap() {
        seed(RoleName.SUPER_ADMIN, AuthUserStatus.SUSPENDED);
        AuthUser other = seed(RoleName.USER, AuthUserStatus.ACTIVE);

        assertRefused(AuthErrorCode.CONFLICT, () -> admin.bootstrapSuperAdmin(other.email()));
    }

    /** AU-9: Redis and the hash are slow; a connection held meanwhile is missing for everybody else. */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void noPooledConnectionIsHeldWhileThePasswordOfADeletionIsChecked(boolean clientKnown) throws Exception {
        AuthUser user = seed(RoleName.USER, AuthUserStatus.ACTIVE);
        HikariPoolMXBean pool = dataSource.unwrap(HikariDataSource.class).getHikariPoolMXBean();
        List<String> heldDuring = new CopyOnWriteArrayList<>();
        doAnswer(invocation -> {
            if (staysInUse(pool)) {
                heldDuring.add("admit");
            }
            return Duration.ZERO;
        }).when(loginFailures).admit(anyString(), anyString(), any(Instant.class));
        doAnswer(invocation -> {
            if (staysInUse(pool)) {
                heldDuring.add("matches");
            }
            return invocation.callRealMethod();
        }).when(passwordHasher).matches(anyString(), anyString());

        assertThat((clientKnown
                ? erasure.requestDeletion(user.id(), PASSWORD, "198.51.100.7")
                : erasure.requestDeletion(user.id(), PASSWORD)).status()).isEqualTo("IN_PROGRESS");

        assertThat(heldDuring).isEmpty();
    }

    /** A scheduled job may use a connection for a moment; one of the waiting request stays in use. */
    private static boolean staysInUse(HikariPoolMXBean pool) throws InterruptedException {
        for (int i = 0; i < 40 && pool.getActiveConnections() > 0; i++) {
            Thread.sleep(50);
        }
        return pool.getActiveConnections() > 0;
    }

    /** A password changed after it was checked wins, as on change-password. */
    @Test
    void aPasswordChangedWhileItWasCheckedStartsNoDeletion() {
        AuthUser user = seed(RoleName.USER, AuthUserStatus.ACTIVE);
        doAnswer(invocation -> {
            Object matched = invocation.callRealMethod();
            threads.submit(() -> jdbc.update(
                    "UPDATE auth_users SET password_hash = 'changed-meanwhile' WHERE id = ?", user.id()))
                    .get(20, TimeUnit.SECONDS);
            return matched;
        }).when(passwordHasher).matches(anyString(), anyString());

        assertRefused(AuthErrorCode.CONFLICT, () -> erasure.requestDeletion(user.id(), PASSWORD));

        assertUntouched(user);
    }

    /** A password change that has the account when the deletion gets there is waited for, and wins. */
    @Test
    void aPasswordChangeThatIsNotCommittedYetIsWaitedFor() throws Exception {
        AuthUser user = seed(RoleName.USER, AuthUserStatus.ACTIVE);
        Future<?> deletion;
        try (Connection change = dataSource.getConnection()) {
            change.setAutoCommit(false);
            try (PreparedStatement update = change.prepareStatement(
                    "UPDATE auth_users SET password_hash = 'changed-meanwhile' WHERE id = ?")) {
                update.setObject(1, user.id());
                update.executeUpdate();
            }
            deletion = threads.submit(() -> erasure.requestDeletion(user.id(), PASSWORD));
            awaitAWaitingLock();
            change.commit();
        }

        assertThat(outcome(deletion)).isInstanceOfSatisfying(AuthException.class,
                refused -> assertThat(refused.errorCode()).isEqualTo(AuthErrorCode.CONFLICT));
        assertUntouched(user);
    }

    private void awaitAWaitingLock() throws InterruptedException {
        for (int i = 0; i < 400; i++) {
            if (jdbc.queryForObject("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'"
                    + " AND datname = current_database()", Integer.class) > 0) {
                return;
            }
            Thread.sleep(50);
        }
        throw new AssertionError("nothing waited for the account within 20 s");
    }

    /** AU-2: apart from the password check, an operator's deletion is the owner's own one. */
    @Test
    void anOperatorsDeletionLeavesTheSameBehindAsTheOwnersOwn() {
        AuthUser byOwner = withASessionAndAResetLink(seed(RoleName.USER, AuthUserStatus.ACTIVE));
        AuthUser byOperator = withASessionAndAResetLink(seed(RoleName.USER, AuthUserStatus.SUSPENDED));

        erasure.requestDeletion(byOwner.id(), PASSWORD);
        OperatorDeletion deletion = operator.delete(
                byOperator.id(), " " + byOperator.email().toUpperCase(Locale.ROOT), false);

        assertThat(deletion.started()).isTrue();
        assertThat(deletion.status()).isEqualTo("IN_PROGRESS");
        assertThat(whatADeletionLeaves(byOperator)).isEqualTo(whatADeletionLeaves(byOwner))
                .containsEntry("account", "ERASURE_IN_PROGRESS +1")
                .containsEntry("requests", "IN_PROGRESS")
                .containsEntry("tombstones", 1L)
                .containsEntry("events", "UserErasureRequested")
                .containsEntry("sessions", "ACCOUNT_ERASURE")
                .containsEntry("open_reset_links", 0L);
        verify(loginFailures).forgetAccount(byOperator.email());
        assertThat(jdbc.queryForList("SELECT action_type, result, actor_user_id::text, actor_roles FROM "
                + "admin_audit_events WHERE target_resource_id = ?", byOperator.id()))
                .singleElement().satisfies(row -> assertThat(row.values().stream().map(String::valueOf)).containsExactly(
                        "ADMIN_USER_DELETION_REQUESTED", "SUCCESS", "00000000-0000-0000-0000-000000000000",
                        "HOST_COMMAND"));
    }

    @Test
    void aSecondRunOfTheOperatorReportsTheDeletionAndAddsNothing() {
        AuthUser user = seed(RoleName.USER, AuthUserStatus.SUSPENDED);
        UUID requestId = operator.delete(user.id(), user.email(), false).requestId();
        Map<String, Object> afterTheFirst = whatADeletionLeaves(user);

        assertThat(operator.delete(user.id(), user.email(), false))
                .isEqualTo(new OperatorDeletion(requestId, "IN_PROGRESS", false));
        assertThat(operator.delete(user.id(), user.email(), true))
                .isEqualTo(new OperatorDeletion(requestId, "IN_PROGRESS", false));

        assertThat(whatADeletionLeaves(user)).isEqualTo(afterTheFirst);
        assertThat(auditRows(user)).isEqualTo(1);
    }

    @ParameterizedTest
    @EnumSource(value = AuthUserStatus.class, names = {"PENDING_VERIFICATION", "ACTIVE", "SUSPENDED", "BANNED"})
    void aDryRunOfTheOperatorSaysThatADeletionCouldStartAndChangesNothing(AuthUserStatus status) {
        AuthUser user = seed(RoleName.USER, status);

        assertThat(operator.delete(user.id(), user.email(), true)).isEqualTo(new OperatorDeletion(null, "NONE", false));

        assertUntouched(user);
        assertThat(auditRows(user)).isZero();
    }

    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void theOperatorCannotDeleteTheLastActiveSuperAdminOrAnUnknownAccount(boolean dryRun) {
        AuthUser last = seed(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE);

        assertRefused(AuthErrorCode.LAST_SUPER_ADMIN, () -> operator.delete(last.id(), last.email(), dryRun));
        assertRefused(AuthErrorCode.USER_NOT_FOUND, () -> operator.delete(UUID.randomUUID(), last.email(), dryRun));

        assertUntouched(last);
        assertThat(auditRows(last)).isZero();
    }

    /** An id copied from another request must not delete that person's account. */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void anIdAndAnAddressOfTwoAccountsDeleteNeither(boolean dryRun) {
        AuthUser asked = seed(RoleName.USER, AuthUserStatus.SUSPENDED);
        AuthUser another = seed(RoleName.USER, AuthUserStatus.SUSPENDED);

        assertRefused(AuthErrorCode.USER_NOT_FOUND, () -> operator.delete(another.id(), asked.email(), dryRun));

        assertUntouched(asked);
        assertUntouched(another);
        assertThat(auditRows(another)).isZero();

        operator.delete(another.id(), another.email(), false);
        assertRefused(AuthErrorCode.USER_NOT_FOUND, () -> operator.delete(another.id(), asked.email(), dryRun));
    }

    /** The address is gone once a deletion is complete, so a later run can only read its state. */
    @Test
    void aRunAfterTheDeletionIsCompleteReportsIt() {
        AuthUser user = seed(RoleName.USER, AuthUserStatus.SUSPENDED);
        UUID requestId = operator.delete(user.id(), user.email(), false).requestId();
        jdbc.update("UPDATE erasure_requests SET status = 'COMPLETE' WHERE id = ?", requestId);
        jdbc.update("UPDATE auth_users SET status = 'ERASED', email = ? WHERE id = ?",
                "erased-" + user.id() + "@invalid.localhost", user.id());

        assertThat(operator.delete(user.id(), user.email(), false))
                .isEqualTo(new OperatorDeletion(requestId, "COMPLETE", false));
        assertThat(auditRows(user)).isEqualTo(1);
    }

    /** The suspended holder cannot act, so another active one is enough. */
    @Test
    void aSuspendedSuperAdminCanBeDeletedWhileAnotherOneIsActive() {
        seed(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE);
        AuthUser suspended = seed(RoleName.SUPER_ADMIN, AuthUserStatus.SUSPENDED);

        assertThat(operator.delete(suspended.id(), suspended.email(), false).started()).isTrue();
    }

    /** A restored database can hold an account that is locked for its deletion without a request (PRIV-001). */
    @ParameterizedTest
    @ValueSource(booleans = {true, false})
    void anAccountLockedWithoutARequestIsLeftToTheRestoreReplay(boolean dryRun) {
        AuthUser user = seed(RoleName.USER, AuthUserStatus.ERASURE_IN_PROGRESS);

        assertRefused(AuthErrorCode.ACCOUNT_ERASURE_IN_PROGRESS,
                () -> operator.delete(user.id(), user.email(), dryRun));
    }

    private AuthUser withASessionAndAResetLink(AuthUser user) {
        jdbc.update("INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, token_family_id, "
                        + "family_started_at) VALUES (?, ?, ?, now() + interval '1 day', ?, now())",
                UUID.randomUUID(), user.id(), "session-of-" + user.id(), UUID.randomUUID());
        jdbc.update("INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at) "
                + "VALUES (?, ?, ?, now() + interval '1 hour', now())",
                UUID.randomUUID(), user.id(), "reset-of-" + user.id());
        return user;
    }

    /** Everything a deletion request writes, without ids and times. */
    private Map<String, Object> whatADeletionLeaves(AuthUser user) {
        return jdbc.queryForMap("""
                SELECT (SELECT status || ' +' || (session_epoch - ?) FROM auth_users WHERE id = u.id) AS account,
                       (SELECT string_agg(status || coalesce(durable_recording_status, ''), ',')
                          FROM erasure_requests WHERE auth_user_id = u.id) AS requests,
                       (SELECT count(*) FROM erased_user_tombstones WHERE auth_user_id = u.id) AS tombstones,
                       (SELECT string_agg(event_type, ',') FROM outbox_events
                         WHERE payload LIKE '%' || u.id || '%') AS events,
                       (SELECT string_agg(revoked_reason, ',') FROM refresh_tokens
                         WHERE user_id = u.id AND revoked) AS sessions,
                       (SELECT count(*) FROM password_reset_tokens
                         WHERE user_id = u.id AND consumed_at IS NULL) AS open_reset_links
                  FROM auth_users u WHERE u.id = ?
                """, user.sessionEpoch(), user.id());
    }

    private long auditRows(AuthUser user) {
        return jdbc.queryForObject("SELECT count(*) FROM admin_audit_events WHERE target_resource_id = ?",
                Long.class, user.id());
    }

    private void assertUntouched(AuthUser user) {
        AuthUser after = users.findById(user.id()).orElseThrow();
        assertThat(after.status()).isEqualTo(user.status());
        assertThat(after.sessionEpoch()).isEqualTo(user.sessionEpoch());
        assertThat(jdbc.queryForObject("SELECT (SELECT count(*) FROM erasure_requests WHERE auth_user_id = ?)"
                + " + (SELECT count(*) FROM erased_user_tombstones WHERE auth_user_id = ?)"
                + " + (SELECT count(*) FROM outbox_events WHERE payload LIKE ?)",
                Long.class, user.id(), user.id(), "%" + user.id() + "%")).isZero();
    }

    private static void assertRefused(AuthErrorCode code, Runnable action) {
        assertThatThrownBy(action::run)
                .isInstanceOfSatisfying(AuthException.class, refused -> assertThat(refused.errorCode()).isEqualTo(code));
    }

    private AuthUser seed(RoleName roleName, AuthUserStatus status) {
        Role role = roles.findByName(roleName).map(entity -> new Role(entity.getId(), entity.getName())).orElseThrow();
        AuthUser user = users.save(new AuthUser(UUID.randomUUID(), "deletion-" + UUID.randomUUID() + "@example.test",
                passwordHasher.hash(PASSWORD), status, null, Set.of(role), Instant.now(), null));
        jdbc.update("UPDATE auth_users SET email_verified = true WHERE id = ?", user.id());
        return user;
    }

    private static Throwable outcome(Future<?> task) throws Exception {
        try {
            task.get(20, TimeUnit.SECONDS);
            return null;
        } catch (ExecutionException failed) {
            return failed.getCause();
        }
    }

    /** Parks the first thread that reaches it until the test opens it; later callers pass straight through. */
    private static final class Gate {
        private final AtomicBoolean armed = new AtomicBoolean(true);
        private final CountDownLatch reached = new CountDownLatch(1);
        private final CountDownLatch open = new CountDownLatch(1);

        void pass() throws InterruptedException {
            if (armed.compareAndSet(true, false)) {
                reached.countDown();
                open.await(30, TimeUnit.SECONDS);
            }
        }
    }
}
