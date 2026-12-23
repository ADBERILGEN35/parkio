package com.parkio.auth.infrastructure.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;

import com.parkio.auth.application.AccountErasureApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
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

/** What a deletion request holds and leaves behind, on PostgreSQL. */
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
    @Autowired private AuthUserRepository users;
    @Autowired private RoleJpaRepository roles;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoSpyBean private PasswordHasher passwordHasher;

    private final ExecutorService threads = Executors.newFixedThreadPool(2);

    @AfterEach
    void stopThreads() {
        threads.shutdownNow();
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
}
