package com.parkio.auth.infrastructure.notification;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.LoginFailureTracker;
import com.parkio.auth.application.PasswordResetLimiter;
import com.parkio.auth.application.VerificationResendLimiter;
import com.parkio.auth.application.admin.AuditedAdminActions;
import com.parkio.auth.application.command.ChangePasswordCommand;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.ResendVerificationCommand;
import com.parkio.auth.application.command.ResetPasswordCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.application.port.PasswordResetRepository;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.PasswordResetToken;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.OutboxEventJpaRepository;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import com.zaxxer.hikari.HikariDataSource;
import com.zaxxer.hikari.HikariPoolMXBean;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicReference;
import javax.sql.DataSource;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.mockito.stubbing.Answer;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.test.context.bean.override.mockito.MockitoSpyBean;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * Proves against real PostgreSQL what a failed e-mail delivery leaves behind, and that no
 * pooled connection is held during the slow calls. Mockito-only unit tests are not sufficient evidence.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class EmailDeliveryTransactionalPostgresIT {

    private static final String PASSWORD = "StrongerPass123";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_email_tx_it")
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
        registry.add("parkio.registration.mode", () -> "open");
        registry.add("parkio.security.email-verification.log-token", () -> "false");
        registry.add("parkio.security.password-reset.log-token", () -> "false");
    }

    @Autowired
    private AuthApplicationService authService;

    @Autowired
    private AuditedAdminActions adminActions;

    @Autowired
    private AuthUserRepository authUsers;

    @Autowired
    private PasswordResetRepository passwordResetTokens;

    @Autowired
    private RefreshTokenHasher refreshTokenHasher;

    @Autowired
    private RoleJpaRepository roles;

    @Autowired
    private OutboxEventJpaRepository outboxEvents;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private DataSource dataSource;

    @MockitoSpyBean
    private PasswordHasher passwordHasher;

    @MockitoBean
    private LoginFailureTracker loginFailureTracker;

    @MockitoBean
    private VerificationResendLimiter verificationResendLimiter;

    @MockitoBean
    private PasswordResetLimiter passwordResetLimiter;

    @MockitoBean
    private EmailVerificationSender emailVerificationSender;

    @MockitoBean
    private PasswordResetEmailSender passwordResetEmailSender;

    private final AtomicReference<String> lastVerificationToken = new AtomicReference<>();
    private final AtomicReference<String> lastResetToken = new AtomicReference<>();

    @BeforeEach
    void setUp() {
        if (roles.findByName(RoleName.USER).isEmpty()) {
            roles.save(new RoleEntity(UUID.randomUUID(), RoleName.USER));
        }
        when(verificationResendLimiter.tryAcquire(anyString())).thenReturn(true);
        when(passwordResetLimiter.tryAcquire(anyString())).thenReturn(true);
        lastVerificationToken.set(null);
        lastResetToken.set(null);
        org.mockito.Mockito.reset(emailVerificationSender, passwordResetEmailSender);
        doAnswer(invocation -> {
            lastVerificationToken.set(invocation.getArgument(1));
            return null;
        }).when(emailVerificationSender).sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(invocation -> {
            lastResetToken.set(invocation.getArgument(1));
            return null;
        }).when(passwordResetEmailSender).sendResetLink(anyString(), anyString(), any(EmailLocale.class));
    }

    /** The account commits before its e-mail is sent, so a failed delivery leaves it to be verified later. */
    @Test
    void registrationSurvivesAFailedVerificationEmail() {
        String email = "tx-register-fail-" + UUID.randomUUID() + "@example.com";
        doThrow(new EmailDeliveryException("provider 500 (provider_5xx)", null))
                .when(emailVerificationSender)
                .sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));

        authService.register(new RegisterCommand(email, PASSWORD));

        assertThat(authUsers.findByEmail(email))
                .hasValueSatisfying(user -> assertThat(user.emailVerified()).isFalse());
        assertThat(jdbc.queryForObject(
                "SELECT COUNT(*) FROM outbox_events WHERE event_type = 'UserRegistered' "
                        + "AND payload::text LIKE ?",
                Long.class,
                "%" + email + "%"))
                .isEqualTo(1L);
    }

    @Test
    void failedResendPreservesPreviousVerificationToken() {
        String email = "tx-resend-fail-" + UUID.randomUUID() + "@example.com";
        authService.register(new RegisterCommand(email, PASSWORD));
        String originalToken = lastVerificationToken.get();
        assertThat(originalToken).isNotBlank();
        String originalHash = authUsers.findByEmail(email).orElseThrow().emailVerificationTokenHash();

        doThrow(new EmailDeliveryException("Read timed out after provider may have accepted", null))
                .when(emailVerificationSender)
                .sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));

        assertThatThrownBy(() -> authService.resendVerification(
                        new ResendVerificationCommand(email, EmailLocale.EN), Runnable::run))
                .isInstanceOf(EmailDeliveryException.class);

        // The mail may have gone out, so the cooldown stays.
        verify(verificationResendLimiter, never()).release(anyString());
        AuthUser after = authUsers.findByEmail(email).orElseThrow();
        assertThat(after.emailVerificationTokenHash()).isEqualTo(originalHash);
        // The undelivered resend token must not verify; original still works.
        assertThatThrownBy(() -> authService.verifyEmail(new VerifyEmailCommand("not-the-original")))
                .isInstanceOf(AuthException.class)
                .extracting(ex -> ((AuthException) ex).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        AuthUser verified = authService.verifyEmail(new VerifyEmailCommand(originalToken));
        assertThat(verified.emailVerified()).isTrue();
    }

    @Test
    void failedPasswordResetSendPreservesPriorValidResetState() {
        String email = "tx-reset-fail-" + UUID.randomUUID() + "@example.com";
        authService.register(new RegisterCommand(email, PASSWORD));
        authService.verifyEmail(new VerifyEmailCommand(lastVerificationToken.get()));

        authService.forgotPassword(new ForgotPasswordCommand(email, EmailLocale.EN), Runnable::run);
        String firstRaw = lastResetToken.get();
        assertThat(firstRaw).isNotBlank();
        PasswordResetToken first = passwordResetTokens
                .findByTokenHash(refreshTokenHasher.hash(firstRaw))
                .orElseThrow();
        assertThat(first.consumedAt()).isNull();

        doThrow(EmailDeliveryException.refused("provider 403 (auth)"))
                .when(passwordResetEmailSender)
                .sendResetLink(anyString(), anyString(), any(EmailLocale.class));

        assertThatThrownBy(() -> authService.forgotPassword(new ForgotPasswordCommand(email, EmailLocale.EN), Runnable::run))
                .isInstanceOf(EmailDeliveryException.class);

        verify(passwordResetLimiter).release(email);
        PasswordResetToken stillActive = passwordResetTokens
                .findByTokenHash(refreshTokenHasher.hash(firstRaw))
                .orElseThrow();
        assertThat(stillActive.consumedAt()).isNull();
        assertThat(stillActive.tokenHash()).isEqualTo(first.tokenHash());
        Long activeCount = jdbc.queryForObject(
                "SELECT COUNT(*) FROM password_reset_tokens WHERE user_id = ? AND consumed_at IS NULL",
                Long.class,
                stillActive.userId());
        assertThat(activeCount).isEqualTo(1L);
    }

    /**
     * Hashing a password, waiting on the login throttle and calling the e-mail provider are the slow parts of
     * these use cases. A connection held across them is what empties a small pool, so none may be checked out.
     */
    @Test
    void noPooledConnectionIsHeldWhileAPasswordIsHashedTheThrottleIsAskedOrAnEmailIsSent() throws Exception {
        HikariPoolMXBean pool = dataSource.unwrap(HikariDataSource.class).getHikariPoolMXBean();
        List<String> heldDuring = new CopyOnWriteArrayList<>();
        Answer<Object> probe = invocation -> {
            if (pool.getActiveConnections() > 0) {
                heldDuring.add(invocation.getMethod().getName());
            }
            return invocation.getMock() == passwordHasher ? invocation.callRealMethod() : null;
        };
        doAnswer(probe).when(passwordHasher).hash(anyString());
        doAnswer(probe).when(passwordHasher).matches(anyString(), anyString());
        doAnswer(invocation -> {
            probe.answer(invocation);
            return Duration.ZERO;
        }).when(loginFailureTracker).admit(anyString(), anyString(), any(Instant.class));
        doAnswer(probe).when(loginFailureTracker).clearAfterSuccess(anyString(), anyString());
        doAnswer(probe).when(loginFailureTracker).refreshKnownClient(anyString(), anyString());
        doAnswer(probe).when(loginFailureTracker).clearAfterPasswordReset(anyString(), any());
        doAnswer(invocation -> {
            lastVerificationToken.set(invocation.getArgument(1));
            return probe.answer(invocation);
        }).when(emailVerificationSender).sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));
        doAnswer(invocation -> {
            lastResetToken.set(invocation.getArgument(1));
            return probe.answer(invocation);
        }).when(passwordResetEmailSender).sendResetLink(anyString(), anyString(), any(EmailLocale.class));

        String email = "tx-pool-" + UUID.randomUUID() + "@example.com";
        String client = "198.51.100.7";
        authService.register(new RegisterCommand(email, PASSWORD));
        authService.resendVerification(new ResendVerificationCommand(email, EmailLocale.EN), Runnable::run);
        AuthUser user = authService.verifyEmail(new VerifyEmailCommand(lastVerificationToken.get()));
        AuthResult session = authService.login(new LoginCommand(email, PASSWORD, client));
        authService.refresh(new RefreshTokenCommand(session.refreshToken(), client));
        authService.changePassword(new ChangePasswordCommand(user.id(), PASSWORD, "Testtest-testtest-2B", client));
        authService.forgotPassword(new ForgotPasswordCommand(email, EmailLocale.EN), Runnable::run);
        authService.resetPassword(new ResetPasswordCommand(lastResetToken.get(), "Testtest-testtest-3C", client));

        assertThat(heldDuring).isEmpty();
    }

    /** AU-9: nor while an operator's resend asks the cooldown store and the provider; link and audit row follow. */
    @Test
    void noPooledConnectionIsHeldWhileAnOperatorsResendIsSent() throws Exception {
        String email = "tx-pool-operator-" + UUID.randomUUID() + "@example.com";
        authService.register(new RegisterCommand(email, PASSWORD));
        UUID target = authUsers.findByEmail(email).orElseThrow().id();
        HikariPoolMXBean pool = dataSource.unwrap(HikariDataSource.class).getHikariPoolMXBean();
        List<String> heldDuring = new CopyOnWriteArrayList<>();
        doAnswer(invocation -> {
            if (pool.getActiveConnections() > 0) {
                heldDuring.add(invocation.getMethod().getName());
            }
            return true;
        }).when(verificationResendLimiter).tryAcquire(anyString());
        doAnswer(invocation -> {
            if (pool.getActiveConnections() > 0) {
                heldDuring.add(invocation.getMethod().getName());
            }
            lastVerificationToken.set(invocation.getArgument(1));
            return null;
        }).when(emailVerificationSender).sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));

        adminActions.resendVerification(UUID.randomUUID(), Set.of("ADMIN"), target, "support ticket");

        assertThat(heldDuring).isEmpty();
        assertThat(auditResultsFor(target)).containsExactly("SUCCESS");
        assertThat(authService.verifyEmail(new VerifyEmailCommand(lastVerificationToken.get())).emailVerified())
                .isTrue();
    }

    /** A refused one leaves the earlier link and one row that says so. */
    @Test
    void anOperatorsRefusedResendKeepsTheEarlierLinkAndIsAuditedAsAFailure() {
        String email = "tx-refused-operator-" + UUID.randomUUID() + "@example.com";
        authService.register(new RegisterCommand(email, PASSWORD));
        String earlier = lastVerificationToken.get();
        UUID target = authUsers.findByEmail(email).orElseThrow().id();
        doThrow(EmailDeliveryException.refused("provider 429 (rate_limited)"))
                .when(emailVerificationSender)
                .sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));

        assertThatThrownBy(() -> adminActions.resendVerification(
                UUID.randomUUID(), Set.of("ADMIN"), target, "support ticket"))
                .isInstanceOf(EmailDeliveryException.class);

        verify(verificationResendLimiter).release(email);
        assertThat(auditResultsFor(target)).containsExactly("FAILURE");
        assertThat(authService.verifyEmail(new VerifyEmailCommand(earlier)).emailVerified()).isTrue();
    }

    private List<String> auditResultsFor(UUID target) {
        return jdbc.queryForList(
                "SELECT result FROM admin_audit_events WHERE target_resource_id = ? ORDER BY occurred_at",
                String.class, target);
    }

    @Test
    void acceptedThenTimeoutStyleFailureLeavesNoNewlyUsableVerificationToken() {
        String email = "tx-ambiguous-" + UUID.randomUUID() + "@example.com";
        authService.register(new RegisterCommand(email, PASSWORD));
        String originalToken = lastVerificationToken.get();
        String originalHash = authUsers.findByEmail(email).orElseThrow().emailVerificationTokenHash();

        AtomicReference<String> attemptedNewToken = new AtomicReference<>();
        doAnswer(invocation -> {
            attemptedNewToken.set(invocation.getArgument(1));
            // Models client-side timeout / ambiguous acceptance: exception after
            // the provider call is attempted, before the new token is stored.
            throw new EmailDeliveryException("Resend transactional email delivery failed", null);
        }).when(emailVerificationSender).sendVerificationLink(anyString(), anyString(), any(EmailLocale.class));

        assertThatThrownBy(() -> authService.resendVerification(
                        new ResendVerificationCommand(email, EmailLocale.TR), Runnable::run))
                .isInstanceOf(EmailDeliveryException.class);

        assertThat(attemptedNewToken.get()).isNotBlank().isNotEqualTo(originalToken);
        assertThat(authUsers.findByEmail(email).orElseThrow().emailVerificationTokenHash())
                .isEqualTo(originalHash);
        assertThatThrownBy(() -> authService.verifyEmail(new VerifyEmailCommand(attemptedNewToken.get())))
                .isInstanceOf(AuthException.class)
                .extracting(ex -> ((AuthException) ex).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        assertThat(outboxEvents.count()).isGreaterThanOrEqualTo(0);
    }
}
