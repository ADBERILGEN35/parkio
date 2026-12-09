package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.doAnswer;

import com.parkio.auth.application.admin.AdminApplicationService;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Instant;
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
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/** The last active SUPER_ADMIN guard under two suspensions at the same moment, on PostgreSQL. */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class LastSuperAdminSuspensionPostgresIT {

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_last_super_admin_it")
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
    }

    @Autowired private AdminApplicationService admin;
    @Autowired private AuthUserRepository users;
    @Autowired private RoleJpaRepository roles;
    @Autowired private JdbcTemplate jdbc;

    @MockitoSpyBean private RefreshTokenRepository refreshTokens;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
    }

    /**
     * The first suspension is parked after its check, before it commits; the second runs meanwhile. Only one
     * may succeed: the other finds the first one's account no longer counting and is refused.
     */
    @Test
    void twoSuperAdminsSuspendingEachOtherAtOnceLeaveOneActive() throws Exception {
        UUID first = seedSuperAdmin("first");
        UUID second = seedSuperAdmin("second");
        // Only these two can sign in as SUPER_ADMIN.
        jdbc.update("UPDATE auth_users SET status = 'SUSPENDED' WHERE id NOT IN (?, ?) AND id IN "
                + "(SELECT user_id FROM auth_user_roles ur JOIN roles r ON r.id = ur.role_id WHERE r.name = 'SUPER_ADMIN')",
                first, second);
        Gate revoking = new Gate();
        doAnswer(invocation -> {
            revoking.pass();
            return invocation.callRealMethod();
        }).when(refreshTokens).revokeAllActiveForUser(any(), any(), any());

        Future<?> a = threads.submit(() -> admin.suspendUser(first, Set.of("SUPER_ADMIN"), second, "one"));
        assertThat(revoking.reached.await(20, TimeUnit.SECONDS)).isTrue();
        Future<?> b = threads.submit(() -> admin.suspendUser(second, Set.of("SUPER_ADMIN"), first, "two"));
        try {
            b.get(1500, TimeUnit.MILLISECONDS);
        } catch (TimeoutException queued) {
            // Expected with the lock: it waits for the first suspension.
        } catch (ExecutionException refused) {
            // Checked below.
        }
        revoking.open.countDown();

        List<Throwable> outcomes = java.util.Arrays.asList(outcome(a), outcome(b));
        assertThat(outcomes).filteredOn(error -> error == null).hasSize(1);
        assertThat(outcomes).filteredOn(error -> error instanceof AuthException auth
                && auth.errorCode() == AuthErrorCode.LAST_SUPER_ADMIN).hasSize(1);
        assertThat(users.countByRoleAndStatus(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE)).isEqualTo(1);
    }

    private UUID seedSuperAdmin(String label) {
        Role role = roles.findByName(RoleName.SUPER_ADMIN)
                .map(entity -> new Role(entity.getId(), entity.getName())).orElseThrow();
        AuthUser user = new AuthUser(UUID.randomUUID(), label + "-" + UUID.randomUUID() + "@example.test",
                "synthetic-password-hash", AuthUserStatus.ACTIVE, null, Set.of(role), Instant.now(), null);
        users.save(user);
        return user.id();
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
