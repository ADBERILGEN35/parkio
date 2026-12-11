package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.timeout;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockMvcRequestBuilders;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * #994 review N5, INVITE mode: a registration that PostgreSQL picks as a deadlock victim runs once more in a new
 * transaction, with the mail slot it already took. The caller gets one answer and the address one mail.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
@AutoConfigureMockMvc
class RegistrationDeadlockRetryPostgresIT {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";
    private static final String OWNER_PASSWORD = "Testtest-testtest-2B";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_deadlock").withUsername("parkio").withPassword("parkio");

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
        registry.add("parkio.registration.mode", () -> "invite");
    }

    @Autowired private AuthApplicationService auth;
    @Autowired private RegistrationInviteService invites;
    @Autowired private MockMvc mockMvc;
    @Autowired private RoleJpaRepository roleEntities;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private DataSource dataSource;

    @MockitoBean private LoginFailureTracker loginFailures;
    @MockitoBean private VerificationResendLimiter verificationResendLimiter;
    @MockitoBean private PasswordResetLimiter passwordResetLimiter;
    @MockitoBean private RegistrationMailLimiter registrationMailLimiter;
    @MockitoBean private EmailVerificationSender emailVerificationSender;
    @MockitoBean private PasswordResetEmailSender passwordResetEmailSender;
    @MockitoBean private AccountExistsNoticeSender accountExistsNoticeSender;

    @BeforeEach
    void stubCollaborators() {
        if (roleEntities.findByName(RoleName.USER).isEmpty()) {
            roleEntities.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
        when(loginFailures.admit(anyString(), anyString(), any())).thenReturn(Duration.ZERO);
        when(loginFailures.recordFailure(anyString(), anyString(), any()))
                .thenReturn(new LoginFailureTracker.LoginFailureOutcome(1, 1, Duration.ZERO, null));
        when(verificationResendLimiter.tryAcquire(anyString())).thenReturn(true);
        when(passwordResetLimiter.tryAcquire(anyString())).thenReturn(true);
        when(registrationMailLimiter.tryAcquire(anyString())).thenReturn(true);
    }

    /**
     * Another transaction holds the account's own invite and then asks for the account, as a registration with
     * that invite does. A same-password takeover with a second invite holds the account and asks for the own
     * invite to release it. The takeover waits first and the other side waits longer before checking, so the
     * takeover is the victim; it runs once more after the other side ends and answers 201.
     */
    @Test
    void aRegistrationThatLosesADeadlockRunsOnceMoreAndMailsOnce() throws Exception {
        String email = "deadlock-retry-" + UUID.randomUUID() + "@example.com";
        String ownInvite = invites.createInvite("deadlock-test");
        String secondInvite = invites.createInvite("deadlock-test");
        auth.register(new RegisterCommand(email, OWNER_PASSWORD, EmailLocale.EN, ownInvite));
        UUID userId = jdbc.queryForObject("SELECT id FROM auth_users WHERE email = ?", UUID.class, email);
        UUID ownInviteId = jdbc.queryForObject("SELECT registration_invite_id FROM auth_users WHERE id = ?",
                UUID.class, userId);
        jdbc.update("UPDATE auth_users SET email_verification_expires_at = now() - interval '1 hour' WHERE id = ?",
                userId);

        CountDownLatch inviteHeld = new CountDownLatch(1);
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            Future<String> other = pool.submit(() -> {
                try (Connection c = dataSource.getConnection()) {
                    c.setAutoCommit(false);
                    try (Statement s = c.createStatement()) {
                        s.execute("SET LOCAL deadlock_timeout = '20s'");
                    }
                    try (PreparedStatement s = c.prepareStatement(
                            "SELECT id FROM registration_invites WHERE id = ? FOR UPDATE")) {
                        s.setObject(1, ownInviteId);
                        s.executeQuery();
                    }
                    inviteHeld.countDown();
                    long until = System.nanoTime() + TimeUnit.SECONDS.toNanos(15);
                    while (System.nanoTime() < until && jdbc.queryForObject(
                            "SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock'",
                            Integer.class) == 0) {
                        Thread.sleep(20);
                    }
                    String outcome;
                    try (PreparedStatement s = c.prepareStatement(
                            "SELECT id FROM auth_users WHERE id = ? FOR UPDATE")) {
                        s.setObject(1, userId);
                        s.executeQuery();
                        outcome = "locked";
                    } catch (SQLException ex) {
                        outcome = "aborted " + ex.getSQLState();
                    }
                    c.rollback();
                    return outcome;
                }
            });
            assertThat(inviteHeld.await(15, TimeUnit.SECONDS)).isTrue();
            Future<Integer> takeover = pool.submit(() -> mockMvc.perform(
                            MockMvcRequestBuilders.post("/api/v1/auth/register")
                                    .header("X-Gateway-Auth", GATEWAY_SECRET)
                                    .contentType(MediaType.APPLICATION_JSON)
                                    .content("{\"email\":\"%s\",\"password\":\"%s\",\"locale\":\"en\",\"inviteToken\":\"%s\"}"
                                            .formatted(email, OWNER_PASSWORD, secondInvite)))
                    .andReturn().getResponse().getStatus());

            assertThat(takeover.get(30, TimeUnit.SECONDS)).isEqualTo(201);
            // The other side got the account only because the takeover's first attempt was rolled back.
            assertThat(other.get(30, TimeUnit.SECONDS)).isEqualTo("locked");
        } finally {
            pool.shutdownNow();
        }

        UUID accountInvite = jdbc.queryForObject("SELECT registration_invite_id FROM auth_users WHERE id = ?",
                UUID.class, userId);
        assertThat(accountInvite).isNotNull().isNotEqualTo(ownInviteId);
        assertThat(jdbc.queryForObject("SELECT reserved_by_user_id FROM registration_invites WHERE id = ?",
                UUID.class, accountInvite)).isEqualTo(userId);
        assertThat(jdbc.queryForObject("SELECT reserved_by_user_id FROM registration_invites WHERE id = ?",
                UUID.class, ownInviteId)).isNull();
        assertThat(jdbc.queryForObject("""
                SELECT count(*) FROM outbox_events
                 WHERE aggregate_id = ? AND event_type = 'UserRegistrationRestarted'""", Integer.class, userId))
                .isEqualTo(1);
        // One slot and one mail per request: the first registration's and the takeover's, none for the retry.
        verify(registrationMailLimiter, timeout(2000).times(2)).tryAcquire(email);
        verify(emailVerificationSender, timeout(2000).times(2)).sendVerificationLink(eq(email), anyString(), any());
    }
}
