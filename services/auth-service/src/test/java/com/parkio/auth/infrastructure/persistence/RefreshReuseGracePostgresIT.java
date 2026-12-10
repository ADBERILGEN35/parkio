package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.port.AccessTokenIssuer;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import java.util.UUID;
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
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * The one replay a rotated refresh token is allowed inside its grace window, on PostgreSQL: the claim is a
 * conditional update behind the account lock, so of two replays at the same moment only one may be granted.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class RefreshReuseGracePostgresIT {

    private static final String PASSWORD = "Testtest-testtest-1A";  // policy-valid, low-entropy test value

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_refresh_grace_it")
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
        registry.add("parkio.security.jwt.refresh-reuse-grace", () -> "PT30S");
    }

    @Autowired private AuthApplicationService auth;
    @Autowired private AuthUserRepository users;
    @Autowired private RefreshTokenRepository refreshTokens;
    @Autowired private RefreshTokenHasher hasher;
    @Autowired private RoleJpaRepository roles;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoSpyBean private PasswordHasher passwordHasher;
    @MockitoSpyBean private AccessTokenIssuer accessTokenIssuer;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
    }

    @Test
    void aReplayInsideTheWindowGetsTheSameSuccessorAndTheSessionGoesOn() {
        AuthUser user = seed();
        String first = login(user);
        String successor = auth.refresh(new RefreshTokenCommand(first)).refreshToken();
        long epoch = auth.sessionEpoch(user.id());

        AuthResult replayed = auth.refresh(new RefreshTokenCommand(first));

        assertThat(replayed.refreshToken()).isEqualTo(successor);
        assertThat(auth.sessionEpoch(user.id())).isEqualTo(epoch);
        assertThat(auth.refresh(new RefreshTokenCommand(successor)).refreshToken()).isNotEqualTo(successor);
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isEqualTo(1);
    }

    /**
     * The first replay is parked after its claim, before it commits; the second arrives meanwhile. Whatever the
     * order, one may get the successor and the other must end the family as reuse.
     */
    @Test
    void ofTwoReplaysAtTheSameMomentOneGetsTheSuccessorAndTheOtherEndsTheFamily() throws Exception {
        AuthUser user = seed();
        String first = login(user);
        String successor = auth.refresh(new RefreshTokenCommand(first)).refreshToken();
        long epoch = auth.sessionEpoch(user.id());
        Gate issuing = pauseWhileIssuing();

        Future<AuthResult> replayA = threads.submit(() -> auth.refresh(new RefreshTokenCommand(first)));
        assertThat(issuing.reached.await(20, TimeUnit.SECONDS)).isTrue();
        Future<AuthResult> replayB = threads.submit(() -> auth.refresh(new RefreshTokenCommand(first)));
        try {
            replayB.get(1500, TimeUnit.MILLISECONDS);
        } catch (TimeoutException waitsForTheFirst) {
            // Expected: the second replay queues behind the first one's account lock.
        } catch (ExecutionException refused) {
            // Also acceptable, checked below.
        }
        issuing.open.countDown();

        List<Object> outcomes = new ArrayList<>(List.of(outcome(replayA), outcome(replayB)));
        assertThat(outcomes).filteredOn(o -> o instanceof AuthResult).hasSize(1)
                .first().extracting(o -> ((AuthResult) o).refreshToken()).isEqualTo(successor);
        assertThat(outcomes).filteredOn(o -> o instanceof AuthException).hasSize(1);
        assertThat(refreshTokens.countActiveForUser(user.id(), Instant.now())).isZero();
        assertThat(refreshTokens.findByTokenHash(hasher.hash(first)).orElseThrow().isReusedDetected()).isTrue();
        assertThat(auth.sessionEpoch(user.id())).isEqualTo(epoch + 1);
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

    private AuthUser seed() {
        Role role = roles.findByName(RoleName.USER).map(entity -> new Role(entity.getId(), entity.getName()))
                .orElseThrow();
        return users.save(new AuthUser(UUID.randomUUID(), "grace-" + UUID.randomUUID() + "@example.test",
                passwordHasher.hash(PASSWORD), AuthUserStatus.ACTIVE, null, Set.of(role), Instant.now(), null));
    }

    private static Object outcome(Future<AuthResult> task) throws Exception {
        try {
            return task.get(20, TimeUnit.SECONDS);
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
