package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.admin.AdminApplicationService;
import com.parkio.auth.application.command.ChangePasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.LogoutCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.AccessTokenIssuer;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import jakarta.persistence.EntityManager;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.transaction.support.TransactionTemplate;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * A login or a token rotation that overlaps an operation ending every session of the account must not
 * leave a usable session behind. Row locks and statement snapshots decide this, so it runs on PostgreSQL.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class SessionRevocationRacePostgresIT {

    private static final String PASSWORD = "Testtest-testtest-1A";  // policy-valid, low-entropy test value
    private static final String NEW_PASSWORD = "Testtest-testtest-2B";  // policy-valid, low-entropy test value

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_session_race_it")
                    .withUsername("parkio")
                    .withPassword("parkio");

    @DynamicPropertySource
    static void configureDatabase(DynamicPropertyRegistry registry) {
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

    @Autowired private AuthApplicationService auth;
    @Autowired private AdminApplicationService admin;
    @Autowired private AccountErasureApplicationService erasure;
    @Autowired private AuthUserRepository users;
    @Autowired private RefreshTokenRepository refreshTokens;
    @Autowired private RoleJpaRepository roles;
    @Autowired private TransactionTemplate transactions;
    @Autowired private EntityManager entityManager;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoSpyBean private PasswordHasher passwordHasher;
    @MockitoSpyBean private AccessTokenIssuer accessTokenIssuer;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
    }

    @Test
    void aLoginPastItsPasswordCheckDoesNotSurviveAPasswordChange() throws Exception {
        AuthUser user = seed(RoleName.USER);
        assertRefusedLoginLeavesNoSession(user, () -> auth.changePassword(
                new ChangePasswordCommand(user.id(), PASSWORD, NEW_PASSWORD)));
    }

    @Test
    void aLoginPastItsPasswordCheckDoesNotSurviveLogOutEverywhere() throws Exception {
        AuthUser user = seed(RoleName.USER);
        assertRefusedLoginLeavesNoSession(user, () -> auth.logoutAll(user.id()));
    }

    @Test
    void aLoginPastItsPasswordCheckDoesNotSurviveAModerationSuspension() throws Exception {
        AuthUser user = seed(RoleName.USER);
        assertRefusedLoginLeavesNoSession(user, () -> auth.handleUserSuspended(new UserSuspendedEvent(
                UUID.randomUUID(), UUID.randomUUID(), user.id(), UUID.randomUUID(), Instant.now(), null)));
    }

    @Test
    void aLoginPastItsPasswordCheckDoesNotSurviveAnAdminSuspension() throws Exception {
        AuthUser user = seed(RoleName.USER);
        AuthUser actor = seed(RoleName.ADMIN);
        assertRefusedLoginLeavesNoSession(user,
                () -> admin.suspendUser(actor.id(), Set.of("ADMIN"), user.id(), "synthetic suspension"));
    }

    @Test
    void aLoginBeingIssuedIsRevokedByLogOutEverywhere() throws Exception {
        AuthUser user = seed(RoleName.USER);
        Gate issuing = pauseWhileIssuing();

        assertNoSessionSurvives(user, issuing, () -> login(user), () -> auth.logoutAll(user.id()));
    }

    @Test
    void aRotationBeingIssuedIsRevokedByLogOutEverywhere() throws Exception {
        AuthUser user = seed(RoleName.USER);
        String current = login(user);
        Gate issuing = pauseWhileIssuing();

        assertNoSessionSurvives(user, issuing,
                () -> auth.refresh(new RefreshTokenCommand(current)), () -> auth.logoutAll(user.id()));
    }

    @Test
    void aRotationBeingIssuedIsRevokedByReuseDetection() throws Exception {
        AuthUser user = seed(RoleName.USER);
        String rotatedAway = login(user);
        String current = auth.refresh(new RefreshTokenCommand(rotatedAway)).refreshToken();
        Gate issuing = pauseWhileIssuing();

        assertNoSessionSurvives(user, issuing, () -> auth.refresh(new RefreshTokenCommand(current)), () -> {
            try {
                auth.refresh(new RefreshTokenCommand(rotatedAway));
            } catch (AuthException replayRefused) {
                // The replay is always refused; what matters is the family it revokes.
            }
        });
    }

    @Test
    void aLoginPastItsPasswordCheckDoesNotSurviveAnAccountDeletion() throws Exception {
        AuthUser user = seed(RoleName.USER);
        assertRefusedLoginLeavesNoSession(user, () -> erasure.requestDeletion(user.id(), PASSWORD));
    }

    @Test
    void aLoginBeingIssuedIsRevokedByAnAccountDeletion() throws Exception {
        AuthUser user = seed(RoleName.USER);
        Gate issuing = pauseWhileIssuing();

        assertNoSessionSurvives(user, issuing,
                () -> login(user), () -> erasure.requestDeletion(user.id(), PASSWORD));
    }

    @Test
    void aRotationBeingIssuedIsRevokedByAnAccountDeletion() throws Exception {
        AuthUser user = seed(RoleName.USER);
        String current = login(user);
        Gate issuing = pauseWhileIssuing();

        assertNoSessionSurvives(user, issuing, () -> auth.refresh(new RefreshTokenCommand(current)),
                () -> erasure.requestDeletion(user.id(), PASSWORD));
    }

    /**
     * A restore replay that ended the sessions before it locked the account would wait for the token the
     * rotation is replacing and never see the new one, which is written after its statement began. With the
     * steps in another order the two would wait for each other until PostgreSQL ended one of them.
     */
    @Test
    void aRotationBeingIssuedIsRevokedByARestoreReplay() throws Exception {
        AuthUser user = seed(RoleName.USER);
        String current = login(user);
        Gate issuing = pauseWhileIssuing();

        Throwable rotation = assertNoSessionSurvives(user, issuing,
                () -> auth.refresh(new RefreshTokenCommand(current)),
                () -> transactions.executeWithoutResult(
                        status -> erasure.replayLocalErasureForRestore(user.id(), Instant.now())));

        assertThat(rotation).isNull();
    }

    /** AU-1: the device signs out with the token its own refresh, still on its way, is replacing. */
    @Test
    void aRotationBeingIssuedIsRevokedByASignOutWithTheTokenItReplaces() throws Exception {
        AuthUser user = seed(RoleName.USER);
        String current = login(user);
        Gate issuing = pauseWhileIssuing();

        Throwable rotation = assertNoSessionSurvives(user, issuing,
                () -> auth.refresh(new RefreshTokenCommand(current)), () -> auth.logout(new LogoutCommand(current)));

        assertThat(rotation).isNull();
    }

    /**
     * The same a moment later, when the end of the replaced token is written but not committed: a sign-out that
     * did not wait at the account would wait at that row and never see the new token.
     */
    @Test
    void aRotationWhoseTokenIsWrittenIsRevokedByASignOut() throws Exception {
        AuthUser user = seed(RoleName.USER);
        String current = login(user);
        Gate written = new Gate();
        doAnswer(invocation -> {
            entityManager.flush();
            written.pass();
            return invocation.callRealMethod();
        }).when(accessTokenIssuer).issue(any(), any());

        Throwable rotation = assertNoSessionSurvives(user, written,
                () -> auth.refresh(new RefreshTokenCommand(current)), () -> auth.logout(new LogoutCommand(current)));

        assertThat(rotation).isNull();
    }

    /** The revocation commits while the login is parked between its password check and its token. */
    private void assertRefusedLoginLeavesNoSession(AuthUser user, Runnable endEverySession) throws Exception {
        Gate checked = pauseAfterPasswordCheck();
        Future<?> login = threads.submit(() -> login(user));
        assertThat(checked.reached.await(20, TimeUnit.SECONDS)).isTrue();

        endEverySession.run();
        checked.open.countDown();

        assertThat(outcome(login)).isInstanceOf(AuthException.class);
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isZero();
    }

    /**
     * The revocation starts while the issuer is parked just before its token is written. It may finish at
     * once or wait for the issuer; either way no token of the account may be active once both are done.
     * Returns what the issuer ended with, null when it succeeded.
     */
    private Throwable assertNoSessionSurvives(
            AuthUser user, Gate gate, Callable<?> issuer, Runnable endEverySession) throws Exception {
        Future<?> issuing = threads.submit(issuer);
        assertThat(gate.reached.await(20, TimeUnit.SECONDS)).isTrue();
        Future<?> revoking = threads.submit(endEverySession);
        try {
            revoking.get(1500, TimeUnit.MILLISECONDS);
        } catch (TimeoutException waitsForTheIssuer) {
            // Expected when the revocation queues behind the issuer.
        }
        gate.open.countDown();

        Throwable issued = outcome(issuing);
        assertThat(outcome(revoking)).isNull();
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isZero();
        return issued;
    }

    private Gate pauseAfterPasswordCheck() {
        Gate gate = new Gate();
        doAnswer(invocation -> {
            Object matches = invocation.callRealMethod();
            gate.pass();
            return matches;
        }).when(passwordHasher).matches(anyString(), anyString());
        return gate;
    }

    private Gate pauseWhileIssuing() {
        Gate gate = new Gate();
        doAnswer(invocation -> {
            gate.pass();
            return invocation.callRealMethod();
        }).when(accessTokenIssuer).issue(any(), any());
        return gate;
    }

    private String login(AuthUser user) {
        return auth.login(new LoginCommand(user.email(), PASSWORD, null)).refreshToken();
    }

    private AuthUser seed(RoleName roleName) {
        Role role = roles.findByName(roleName).map(entity -> new Role(entity.getId(), entity.getName())).orElseThrow();
        return users.save(new AuthUser(UUID.randomUUID(), "race-" + UUID.randomUUID() + "@example.test",
                passwordHasher.hash(PASSWORD), AuthUserStatus.ACTIVE, null, Set.of(role), Instant.now(), null));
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
