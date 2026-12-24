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
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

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
import java.util.Map;
import java.util.UUID;
import java.time.Instant;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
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
@AutoConfigureMockMvc
class UnverifiedAddressRegistrationPostgresIT {

    private static final String GATEWAY_SECRET = "test-only-parkio-gateway-internal-secret-0123456789";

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
    @Autowired private MockMvc mockMvc;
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
        // A race armed for an address makes both registrations meet here, inside their transactions and before
        // they read the account.
        when(registrationMailLimiter.tryAcquire(anyString())).thenAnswer(invocation -> {
            String address = invocation.getArgument(0);
            CyclicBarrier meet = barrier;
            if (address.equals(armed) && meet != null) {
                meet.await(10, TimeUnit.SECONDS);
            }
            CountDownLatch go = release;
            if (address.equals(held) && go != null && heldOnce.compareAndSet(false, true)) {
                // The first registration of a held address waits here, inside its transaction and before the row
                // lock, as two BCrypt operations and a Redis call can make it wait in production.
                inside.countDown();
                go.await(20, TimeUnit.SECONDS);
            }
            if (address.contains("-once-")) {
                // Like the Redis limiter: one slot per address per period, to whichever request asks first.
                return slotsTaken.add(address);
            }
            return !address.contains("-cooldown-");
        });
    }

    private final java.util.Set<String> slotsTaken = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private volatile String held;
    private volatile CountDownLatch inside;
    private volatile CountDownLatch release;
    private final java.util.concurrent.atomic.AtomicBoolean heldOnce = new java.util.concurrent.atomic.AtomicBoolean();

    /**
     * #994 review S2: the restart stamp follows the order auth applied the registrations. X registered the address
     * first. The owner's registration (another password) starts first and waits before the row lock; X's
     * same-password registration with a name starts later, takes the row and commits; then the owner's clear
     * commits. The clear, applied last, must carry the later occurredAt, so user-service ends with the owner's
     * state in any delivery order.
     */
    @Test
    void theRestartAppliedLastCarriesTheLaterOccurredAt() throws Exception {
        String email = email("restart-order");
        auth.register(new RegisterCommand(email, STRANGER_PASSWORD));
        inside = new CountDownLatch(1);
        release = new CountDownLatch(1);
        heldOnce.set(false);
        held = email;
        ExecutorService pool = Executors.newSingleThreadExecutor();
        try {
            Future<Integer> owner = pool.submit(() -> registerStatus(email, OWNER_PASSWORD, "tr", null));
            assertThat(inside.await(20, TimeUnit.SECONDS)).isTrue();
            Thread.sleep(5);
            int stranger = registerStatus(email, STRANGER_PASSWORD, "en", "Other Name");
            release.countDown();
            assertThat(List.of(stranger, owner.get(30, TimeUnit.SECONDS))).containsExactly(201, 201);
        } finally {
            held = null;
            release = null;
            pool.shutdownNow();
        }

        assertThat(storedPasswordHash(email)).isEqualTo(AuthUser.UNUSABLE_PASSWORD_HASH);
        List<Map<String, Object>> restarts = jdbc.queryForList("""
                SELECT payload::jsonb ->> 'displayName' AS name, payload::jsonb ->> 'occurredAt' AS occurred
                  FROM outbox_events WHERE aggregate_id = ? AND event_type = 'UserRegistrationRestarted'""",
                storedId(email));
        assertThat(restarts).hasSize(2);
        Instant strangers = restarts.stream().filter(r -> "Other Name".equals(r.get("name")))
                .map(r -> Instant.parse((String) r.get("occurred"))).findFirst().orElseThrow();
        Instant owners = restarts.stream().filter(r -> r.get("name") == null)
                .map(r -> Instant.parse((String) r.get("occurred"))).findFirst().orElseThrow();
        assertThat(owners).isAfter(strangers);
    }

    /**
     * #994 review N1: two first registrations of a new address at once, with different passwords. The unique
     * index refuses one insert; that registration runs again against the account the other created and ends as
     * the second of two registrations in a row would: both answer 201 and the account is cleared (another
     * password). One mail goes out per address (the slot goes to one of them), and the owner can finish.
     */
    @Test
    void twoFirstRegistrationsOfANewAddressBothAnswer201AndEndAsInARow() throws Exception {
        for (int round = 0; round < 4; round++) {
            String email = email("new-once-" + round);

            assertThat(raceRegistrations(email, STRANGER_PASSWORD, OWNER_PASSWORD)).containsExactly(201, 201);

            assertThat(jdbc.queryForObject("SELECT count(*) FROM auth_users WHERE email = ?", Integer.class, email))
                    .isEqualTo(1);
            assertThat(storedPasswordHash(email)).isEqualTo(AuthUser.UNUSABLE_PASSWORD_HASH);
            List<String> verificationLinks = mailed(email, false);
            List<String> finishLinks = mailed(email, true);
            assertThat(verificationLinks.size() + finishLinks.size()).as("mails to %s", email).isEqualTo(1);
            String link;
            if (finishLinks.isEmpty()) {
                // The first registration had the slot and mailed a link the second cleared: "Forgot password".
                auth.forgotPassword(new ForgotPasswordCommand(email), Runnable::run);
                ArgumentCaptor<String> reset = ArgumentCaptor.forClass(String.class);
                verify(passwordResetEmailSender).sendResetLink(eq(email), reset.capture(), any());
                link = reset.getValue();
            } else {
                link = finishLinks.get(0);
            }
            auth.resetPassword(new ResetPasswordCommand(link, CHOSEN_PASSWORD));
            assertThat(auth.login(new LoginCommand(email, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
            assertSignInRefused(email, STRANGER_PASSWORD);
            assertSignInRefused(email, OWNER_PASSWORD);
        }
    }

    /**
     * #994 review N1: a double submit of a first registration (the same password twice at once). The second runs
     * against the account the first created with the same password, so it keeps that password: one verification
     * mail goes out, its link works, and no finish mail is sent.
     */
    @Test
    void aDoubleSubmitOfAFirstRegistrationMailsOneWorkingLink() throws Exception {
        for (int round = 0; round < 4; round++) {
            String email = email("double-once-" + round);

            assertThat(raceRegistrations(email, OWNER_PASSWORD, OWNER_PASSWORD)).containsExactly(201, 201);

            assertThat(storedPasswordHash(email)).startsWith("$2");
            assertThat(mailed(email, false)).as("verification mails to %s", email).hasSize(1);
            assertThat(mailed(email, true)).as("finish mails to %s", email).isEmpty();
            verifyWithTheLiveLink(email);
            assertThat(auth.login(new LoginCommand(email, OWNER_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
        }
    }

    /** The links mailed to the address: finish links (reset mails) or verification links. */
    private List<String> mailed(String email, boolean finish) {
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        if (finish) {
            verify(passwordResetEmailSender, atLeast(0)).sendFinishRegistrationLink(eq(email), token.capture(), any());
        } else {
            verify(emailVerificationSender, atLeast(0)).sendVerificationLink(eq(email), token.capture(), any());
        }
        return token.getAllValues();
    }

    private volatile String armed;
    private volatile CyclicBarrier barrier;

    /**
     * B1 (#994): two registrations of an unverified address at the same time, with a live link, both answer 201
     * (a 409 would tell unverified addresses apart), for the same password and for different ones. The account
     * ends as one of the two orders leaves it: the same password keeps it, another password clears it.
     */
    @Test
    void twoRegistrationsAtOnceBothAnswer201AndLeaveAStateOfOneOrder() throws Exception {
        for (int round = 0; round < 3; round++) {
            String same = email("race-same-" + round);
            auth.register(new RegisterCommand(same, OWNER_PASSWORD));
            assertThat(raceRegistrations(same, OWNER_PASSWORD, OWNER_PASSWORD)).containsExactly(201, 201);
            assertThat(storedPasswordHash(same)).startsWith("$2");
            verifyWithTheLiveLink(same);
            assertThat(auth.login(new LoginCommand(same, OWNER_PASSWORD, CLIENT)).user().email()).isEqualTo(same);

            String different = email("race-different-" + round);
            auth.register(new RegisterCommand(different, STRANGER_PASSWORD));
            assertThat(raceRegistrations(different, STRANGER_PASSWORD, OWNER_PASSWORD)).containsExactly(201, 201);
            // Either order clears it: X then the owner clears; the owner then X clears and re-clears.
            assertThat(storedPasswordHash(different)).isEqualTo(AuthUser.UNUSABLE_PASSWORD_HASH);
            assertSignInRefused(different, STRANGER_PASSWORD);
            assertSignInRefused(different, OWNER_PASSWORD);
        }
    }

    /**
     * N2 (#994): a double submit of the same password after the link expired. Both answer 201 and the person's
     * own password stays: the second request, serialised behind the first's takeover, still matches the stored
     * hash (a takeover with the same password keeps it) and takes the same-password path again.
     */
    @Test
    void aDoubleSubmitOfTheSamePasswordAfterTheLinkExpiredKeepsThePersonsOwnAccount() throws Exception {
        for (int round = 0; round < 3; round++) {
            String email = email("double-submit-" + round);
            auth.register(new RegisterCommand(email, OWNER_PASSWORD));
            jdbc.update("UPDATE auth_users SET email_verification_expires_at = now() - interval '1 hour' WHERE email = ?",
                    email);
            clearInvocations(emailVerificationSender);

            assertThat(raceRegistrations(email, OWNER_PASSWORD, OWNER_PASSWORD)).containsExactly(201, 201);

            assertThat(storedPasswordHash(email)).startsWith("$2");
            verify(passwordResetEmailSender, never()).sendFinishRegistrationLink(eq(email), anyString(), any());
            verifyWithTheLiveLink(email);
            assertThat(auth.login(new LoginCommand(email, OWNER_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
        }
    }

    /** Both registrations go through HTTP (the 409 came from the error handler); answers in submission order. */
    private List<Integer> raceRegistrations(String email, String first, String second) throws Exception {
        ExecutorService pool = Executors.newFixedThreadPool(2);
        try {
            barrier = new CyclicBarrier(2);
            armed = email;
            Future<Integer> a = pool.submit(() -> registerStatus(email, first));
            Future<Integer> b = pool.submit(() -> registerStatus(email, second));
            return List.of(a.get(30, TimeUnit.SECONDS), b.get(30, TimeUnit.SECONDS));
        } finally {
            armed = null;
            barrier = null;
            pool.shutdownNow();
        }
    }

    private int registerStatus(String email, String password) throws Exception {
        return registerStatus(email, password, "en", null);
    }

    private int registerStatus(String email, String password, String locale, String name) throws Exception {
        String body = name == null
                ? "{\"email\":\"%s\",\"password\":\"%s\",\"locale\":\"%s\"}".formatted(email, password, locale)
                : "{\"email\":\"%s\",\"password\":\"%s\",\"locale\":\"%s\",\"displayName\":\"%s\"}"
                        .formatted(email, password, locale, name);
        return mockMvc.perform(post("/api/v1/auth/register")
                        .header("X-Gateway-Auth", GATEWAY_SECRET)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andReturn().getResponse().getStatus();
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

    /**
     * D-D3 amendment 00:30Z: X repeats "another password" on the cleared account, inside the cooldown and after
     * it. Nothing is cancelled: the owner's first finish link still finishes, and then no other link does.
     */
    @Test
    void anotherPasswordAgainCancelsNothingAndTheOwnersFirstLinkFinishes() {
        String email = email("again");
        auth.register(new RegisterCommand(email, OWNER_PASSWORD));
        auth.register(new RegisterCommand(email, STRANGER_PASSWORD));
        String ownersLink = finishLink(email, EmailLocale.TR);

        auth.register(new RegisterCommand(email, OWNER_PASSWORD));
        auth.register(new RegisterCommand(email, STRANGER_PASSWORD));
        String freshLink = finishLink(email, EmailLocale.TR);
        assertThat(freshLink).isNotEqualTo(ownersLink);
        assertThat(storedPasswordHash(email)).isEqualTo(AuthUser.UNUSABLE_PASSWORD_HASH);

        auth.checkResetToken(ownersLink);
        auth.resetPassword(new ResetPasswordCommand(ownersLink, CHOSEN_PASSWORD));

        assertThat(auth.login(new LoginCommand(email, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
        assertThatThrownBy(() -> auth.resetPassword(new ResetPasswordCommand(freshLink, OWNER_PASSWORD)))
                .isInstanceOf(AuthException.class);
    }

    /** The same inside the mail cooldown: nothing is mailed and the owner's link still finishes. */
    @Test
    void anotherPasswordAgainInsideTheCooldownMailsNothingAndCancelsNothing() {
        String email = email("again-cooldown");
        String other = email.replace("again-cooldown", "again-x");
        auth.register(new RegisterCommand(other, OWNER_PASSWORD));
        auth.register(new RegisterCommand(other, STRANGER_PASSWORD));
        String ownersLink = finishLink(other, EmailLocale.TR);
        // From here the address is inside its mail cooldown (the limiter refuses "-cooldown-" addresses).
        jdbc.update("UPDATE auth_users SET email = ? WHERE email = ?", email, other);
        clearInvocations(passwordResetEmailSender);

        auth.register(new RegisterCommand(email, OWNER_PASSWORD));
        auth.register(new RegisterCommand(email, STRANGER_PASSWORD));

        verify(passwordResetEmailSender, never()).sendFinishRegistrationLink(anyString(), anyString(), any());
        auth.resetPassword(new ResetPasswordCommand(ownersLink, CHOSEN_PASSWORD));
        assertThat(auth.login(new LoginCommand(email, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(email);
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

        auth.resendVerification(new ResendVerificationCommand(cooled), Runnable::run);
        String finishLink = finishLink(cooled, EmailLocale.TR);
        auth.forgotPassword(new ForgotPasswordCommand(cooled), Runnable::run);
        ArgumentCaptor<String> resetLink = ArgumentCaptor.forClass(String.class);
        verify(passwordResetEmailSender).sendResetLink(eq(cooled), resetLink.capture(), any());

        // The newest link wins: forgot-password replaced the resend's link.
        assertThatThrownBy(() -> auth.resetPassword(new ResetPasswordCommand(finishLink, CHOSEN_PASSWORD)))
                .isInstanceOf(AuthException.class);
        auth.resetPassword(new ResetPasswordCommand(resetLink.getValue(), CHOSEN_PASSWORD));
        assertThat(auth.login(new LoginCommand(cooled, CHOSEN_PASSWORD, CLIENT)).user().email()).isEqualTo(cooled);
    }

    /** Racing registrations mail their links in either order; exactly one link (the last stored) works. */
    private void verifyWithTheLiveLink(String email) {
        ArgumentCaptor<String> token = ArgumentCaptor.forClass(String.class);
        verify(emailVerificationSender, atLeast(1)).sendVerificationLink(eq(email), token.capture(), any());
        int verified = 0;
        for (String link : token.getAllValues()) {
            try {
                auth.verifyEmail(new VerifyEmailCommand(link));
                verified++;
            } catch (AuthException dead) {
                // an earlier link, replaced by the later registration
            }
        }
        assertThat(verified).isEqualTo(1);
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
