package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeast;
import static org.mockito.Mockito.clearInvocations;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.ResendVerificationCommand;
import com.parkio.auth.application.command.ResetPasswordCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.AccountExistsNoticeSender;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.persistence.entity.RoleEntity;
import com.parkio.auth.infrastructure.persistence.jpa.RoleJpaRepository;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.testcontainers.containers.PostgreSQLContainer;
import org.testcontainers.junit.jupiter.Container;
import org.testcontainers.junit.jupiter.Testcontainers;
import org.testcontainers.utility.DockerImageName;

/**
 * D-D3 amendment on PostgreSQL (Flyway schema, real BCrypt): two registrations of one unverified address never
 * end with one person's password on the other's account. A registration with another password leaves the account
 * without a usable password (stored in the existing column, no migration) and mails a choose-a-password reset link;
 * the same password again keeps today's behaviour. Synthetic example.com addresses and low-entropy passwords only.
 */
@Tag("integration")
@Testcontainers(disabledWithoutDocker = true)
@SpringBootTest
class UnverifiedAddressRegistrationPostgresIT {

    private static final String STRANGER_PASSWORD = "Testtest-testtest-1A";
    private static final String OWNER_PASSWORD = "Testtest-testtest-2B";
    private static final String CHOSEN_PASSWORD = "Testtest-testtest-3C";
    private static final String CLIENT = "198.51.100.7";

    @Container
    static final PostgreSQLContainer<?> POSTGRES =
            new PostgreSQLContainer<>(DockerImageName.parse("postgres:16-alpine"))
                    .withDatabaseName("parkio_auth_unverified_it")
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
    }

    @Autowired private AuthApplicationService auth;
    @Autowired private RoleJpaRepository roleEntities;
    @Autowired private JdbcTemplate jdbc;
    @Autowired private ObjectMapper objectMapper;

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
        // Addresses named "-cooldown-" have had a registration mail within the period.
        when(registrationMailLimiter.tryAcquire(anyString()))
                .thenAnswer(invocation -> !invocation.<String>getArgument(0).contains("-cooldown-"));
    }

    /** Test 1: X first (live link), the owner second with another password. */
    @Test
    void aStrangerFirstThenTheOwnerLeavesNoPasswordUntilTheOwnerChoosesOne() {
        String email = email("stranger-first");
        auth.register(new RegisterCommand(email, STRANGER_PASSWORD));
        String strangerLink = verificationLink(email);

        auth.register(new RegisterCommand(email, OWNER_PASSWORD, EmailLocale.EN, null, "Owner Name"));

        String finishLink = finishLink(email, EmailLocale.EN);
        assertThat(storedPasswordHash(email)).isEqualTo(AuthUser.UNUSABLE_PASSWORD_HASH);
        assertThatThrownBy(() -> auth.verifyEmail(new VerifyEmailCommand(strangerLink)))
                .isInstanceOf(AuthException.class);
        assertSignInRefused(email, STRANGER_PASSWORD);
        assertSignInRefused(email, OWNER_PASSWORD);
        JsonNode restarted = lastRestartedPayload(email);
        assertThat(restarted.hasNonNull("displayName")).isFalse();
        assertThat(restarted.path("locale").asText()).isEqualTo("en");

        auth.resetPassword(new ResetPasswordCommand(finishLink, CHOSEN_PASSWORD));

        assertThat(auth.login(new LoginCommand(email, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
        assertSignInRefused(email, STRANGER_PASSWORD);
        assertSignInRefused(email, OWNER_PASSWORD);
    }

    /** Test 2: the owner first, X second: the same outcome; the owner's earlier link fails afterwards. */
    @Test
    void theOwnerFirstThenAStrangerEndsTheSameWay() {
        String email = email("owner-first");
        auth.register(new RegisterCommand(email, OWNER_PASSWORD));
        String ownerLink = verificationLink(email);

        auth.register(new RegisterCommand(email, STRANGER_PASSWORD, EmailLocale.TR, null, "Stranger Text"));

        String finishLink = finishLink(email, EmailLocale.TR);
        assertThatThrownBy(() -> auth.verifyEmail(new VerifyEmailCommand(ownerLink)))
                .isInstanceOf(AuthException.class);
        assertSignInRefused(email, OWNER_PASSWORD);
        assertSignInRefused(email, STRANGER_PASSWORD);
        assertThat(lastRestartedPayload(email).hasNonNull("displayName")).isFalse();

        auth.resetPassword(new ResetPasswordCommand(finishLink, CHOSEN_PASSWORD));

        assertThat(auth.login(new LoginCommand(email, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
    }

    /** Test 3: the same password again with a live link: a fresh link; it verifies; the password signs in. */
    @Test
    void theSamePasswordAgainWithALiveLinkKeepsThePassword() {
        String email = email("same-live");
        auth.register(new RegisterCommand(email, OWNER_PASSWORD));
        String firstLink = verificationLink(email);
        clearInvocations(emailVerificationSender);

        auth.register(new RegisterCommand(email, OWNER_PASSWORD, EmailLocale.EN, null, "Same Person"));

        String freshLink = verificationLink(email);
        assertThat(freshLink).isNotEqualTo(firstLink);
        verify(passwordResetEmailSender, never()).sendFinishRegistrationLink(eq(email), anyString(), any());
        auth.verifyEmail(new VerifyEmailCommand(freshLink));
        assertThat(auth.login(new LoginCommand(email, OWNER_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
        JsonNode restarted = lastRestartedPayload(email);
        assertThat(restarted.path("displayName").asText()).isEqualTo("Same Person");
        assertThat(restarted.path("locale").asText()).isEqualTo("en");
    }

    /** Test 4: the same password after the link expired: takeover; name and language go to user-service. */
    @Test
    void theSamePasswordAfterTheLinkExpiredTakesTheAccountOver() {
        String email = email("same-expired");
        auth.register(new RegisterCommand(email, OWNER_PASSWORD));
        UUID id = storedId(email);
        jdbc.update("UPDATE auth_users SET email_verification_expires_at = now() - interval '1 hour' WHERE id = ?", id);
        clearInvocations(emailVerificationSender);

        auth.register(new RegisterCommand(email, OWNER_PASSWORD, EmailLocale.EN, null, "Took Over"));

        assertThat(storedId(email)).isEqualTo(id);
        auth.verifyEmail(new VerifyEmailCommand(verificationLink(email)));
        assertThat(auth.login(new LoginCommand(email, OWNER_PASSWORD, CLIENT)).user().id()).isEqualTo(id);
        JsonNode restarted = lastRestartedPayload(email);
        assertThat(restarted.path("userId").asText()).isEqualTo(id.toString());
        assertThat(restarted.path("displayName").asText()).isEqualTo("Took Over");
        assertThat(restarted.path("locale").asText()).isEqualTo("en");
    }

    /** Test 5 and 6: inside the cooldown the account is cleared without a mail; resend and forgot-password finish it. */
    @Test
    void insideTheCooldownTheAccountIsClearedAndAResendSendsTheChooseAPasswordMail() {
        // Every registration of this address is inside the cooldown (see the limiter stub).
        String cooled = email("in-cooldown-");
        auth.register(new RegisterCommand(cooled, OWNER_PASSWORD));

        auth.register(new RegisterCommand(cooled, STRANGER_PASSWORD));

        assertThat(storedPasswordHash(cooled)).isEqualTo(AuthUser.UNUSABLE_PASSWORD_HASH);
        verify(passwordResetEmailSender, never()).sendFinishRegistrationLink(anyString(), anyString(), any());
        assertSignInRefused(cooled, OWNER_PASSWORD);

        auth.resendVerification(new ResendVerificationCommand(cooled));
        String finishLink = finishLink(cooled, EmailLocale.TR);
        auth.forgotPassword(new ForgotPasswordCommand(cooled));
        ArgumentCaptor<String> resetLink = ArgumentCaptor.forClass(String.class);
        verify(passwordResetEmailSender).sendResetLink(eq(cooled), resetLink.capture(), any());

        // The newest link wins: forgot-password replaced the resend's link.
        assertThatThrownBy(() -> auth.resetPassword(new ResetPasswordCommand(finishLink, CHOSEN_PASSWORD)))
                .isInstanceOf(AuthException.class);
        auth.resetPassword(new ResetPasswordCommand(resetLink.getValue(), CHOSEN_PASSWORD));
        assertThat(auth.login(new LoginCommand(cooled, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(cooled);
    }

    private String verificationLink(String email) {
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender, atLeast(1)).sendVerificationLink(eq(email), token.capture(), any());
        List<String> all = token.getAllValues();
        return all.get(all.size() - 1);
    }

    private String finishLink(String email, EmailLocale locale) {
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        verify(passwordResetEmailSender, atLeast(1)).sendFinishRegistrationLink(eq(email), token.capture(), eq(locale));
        List<String> all = token.getAllValues();
        return all.get(all.size() - 1);
    }

    private void assertSignInRefused(String email, String password) {
        assertThatThrownBy(() -> auth.login(new LoginCommand(email, password, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
    }

    private String storedPasswordHash(String email) {
        return jdbc.queryForObject("SELECT password_hash FROM auth_users WHERE email = ?", String.class, email);
    }

    private UUID storedId(String email) {
        return jdbc.queryForObject("SELECT id FROM auth_users WHERE email = ?", UUID.class, email);
    }

    private JsonNode lastRestartedPayload(String email) {
        String payload = jdbc.queryForObject("""
                SELECT payload FROM outbox_events
                 WHERE event_type = 'UserRegistrationRestarted' AND aggregate_id = ?
                 ORDER BY occurred_at DESC, id DESC LIMIT 1""", String.class, storedId(email));
        try {
            return objectMapper.readTree(payload);
        } catch (Exception ex) {
            throw new IllegalStateException(ex);
        }
    }

    private static String email(String label) {
        return "unverified-" + label + "-" + UUID.randomUUID() + "@example.com";
    }
}
