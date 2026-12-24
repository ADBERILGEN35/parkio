package com.parkio.auth.application;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.datatype.jsr310.JavaTimeModule;
import com.parkio.auth.application.command.ChangePasswordCommand;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.LogoutCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.command.ResetPasswordCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.ResendVerificationCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.AccessTokenIssuer;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.application.port.PasswordResetRepository;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.port.RegistrationInviteRepository;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.application.port.SecureTokenGenerator;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.application.result.IssuedAccessToken;
import com.parkio.auth.application.result.RegisterResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent.Reason;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.PasswordResetToken;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RegistrationInvite;
import com.parkio.auth.domain.RegistrationMode;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import com.parkio.auth.domain.exception.MailBudgetSpentException;
import com.parkio.auth.domain.exception.RateLimitedException;
import com.parkio.auth.infrastructure.config.RegistrationProperties;
import com.parkio.auth.infrastructure.notification.EmailDeliveryException;
import java.net.SocketTimeoutException;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.stream.Collectors;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionOperations;

/**
 * Behavioural unit tests for {@link AuthApplicationService} using in-memory fake
 * ports — no Spring context, no database.
 */
class AuthApplicationServiceTest {

    private static final Instant NOW = Instant.parse("2026-06-06T12:00:00Z");
    private static final UUID CASE_A = UUID.fromString("00000000-0000-4000-8000-00000000000a");
    private static final UUID CASE_B = UUID.fromString("00000000-0000-4000-8000-00000000000b");
    private static final Duration REFRESH_REUSE_GRACE = Duration.ofSeconds(10);
    private static final String VALID_PASSWORD = "StrongerPass123";
    /** Policy-valid, low-entropy new password for the change-password throttle tests (H-06). */
    private static final String NEW_PASSWORD = "Testtest-testtest-2B";
    private static final String THIRD_PASSWORD = "Testtest-testtest-3C";
    private static final Role USER_ROLE =
            new Role(UUID.fromString("00000000-0000-0000-0000-000000000001"), RoleName.USER);

    private final SimpleMeterRegistry meters = new SimpleMeterRegistry();
    private FakeAuthUserRepository authUsers;
    private FakeRefreshTokenRepository refreshTokens;
    private FakePasswordResetRepository passwordResetTokens;
    private InMemoryRegistrationInviteRepository registrationInvites;
    private FakeRegistrationMailLimiter registrationMailLimiter;
    private FakeMailBudget mailBudget;
    private Optional<Duration> registrationClientWait;
    private final List<String> registrationClients = new ArrayList<>();
    private FakeAccountExistsNoticeSender noticeSender;
    private FakeOutboxEventAppender outbox;
    private FakeInboxEventRepository inbox;
    private FakePasswordHasher passwordHasher;
    private FakeRefreshTokenHasher refreshTokenHasher;
    /** The gateway-resolved client IP the legitimate user logs in from. */
    private static final String CLIENT = "198.51.100.7";
    /** Another client: an attacker, or the same user on another network. */
    private static final String OTHER_CLIENT = "203.0.113.9";

    private ThrottledLoginFailureTracker loginFailures;
    private InMemoryLoginThrottleStore throttleStore;
    private FakeVerificationResendLimiter verificationResendLimiter;
    private FakePasswordResetLimiter passwordResetLimiter;
    private FakeEmailVerificationSender emailVerificationSender;
    private FakePasswordResetEmailSender passwordResetEmailSender;
    private MutableClock clock;
    private FakeTransactions transactions;
    private FakeAccessTokenIssuer accessTokens;
    private AuthApplicationService service;

    @BeforeEach
    void setUp() {
        authUsers = new FakeAuthUserRepository();
        refreshTokens = new FakeRefreshTokenRepository();
        passwordResetTokens = new FakePasswordResetRepository();
        registrationInvites = new InMemoryRegistrationInviteRepository();
        registrationMailLimiter = new FakeRegistrationMailLimiter();
        mailBudget = new FakeMailBudget();
        registrationClientWait = Optional.empty();
        noticeSender = new FakeAccountExistsNoticeSender();
        outbox = new FakeOutboxEventAppender();
        inbox = new FakeInboxEventRepository();
        passwordHasher = new FakePasswordHasher();
        refreshTokenHasher = new FakeRefreshTokenHasher();
        throttleStore = new InMemoryLoginThrottleStore(() -> clock.instant());
        loginFailures = new ThrottledLoginFailureTracker(throttleStore, LoginThrottleTestKeys.CURRENT);
        verificationResendLimiter = new FakeVerificationResendLimiter();
        passwordResetLimiter = new FakePasswordResetLimiter();
        emailVerificationSender = new FakeEmailVerificationSender();
        passwordResetEmailSender = new FakePasswordResetEmailSender();
        clock = new MutableClock(NOW);
        transactions = new FakeTransactions();
        accessTokens = new FakeAccessTokenIssuer();
        service = buildService(RegistrationMode.OPEN, false);
    }

    private static RegistrationProperties openRegistration() {
        RegistrationProperties properties = new RegistrationProperties();
        properties.setMode(RegistrationMode.OPEN);
        properties.setInviteTtl(Duration.ofDays(7));
        return properties;
    }

    private AuthApplicationService buildService(RegistrationMode mode, boolean priv001Bypass) {
        return buildService(mode, priv001Bypass, true);
    }

    private AuthApplicationService buildService(RegistrationMode mode, boolean priv001Bypass,
                                                boolean enumerationSafe) {
        RegistrationProperties registrationProperties = new RegistrationProperties();
        registrationProperties.setMode(mode);
        registrationProperties.setPriv001aSyntheticBypass(priv001Bypass);
        registrationProperties.setInviteTtl(Duration.ofDays(7));
        RegistrationGateService registrationGate = new RegistrationGateService(
                registrationProperties, registrationInvites, refreshTokenHasher, clock);
        RoleRepository roles = name -> name == RoleName.USER ? Optional.of(USER_ROLE) : Optional.empty();
        AccessTokenIssuer accessTokenIssuer = accessTokens;
        SecureTokenGenerator tokenGenerator = new FakeSecureTokenGenerator();
        AuthApplicationService built = new AuthApplicationService(
                authUsers, roles, refreshTokens, passwordResetTokens, outbox, inbox,
                passwordHasher, accessTokenIssuer, refreshTokenHasher, tokenGenerator, loginFailures,
                verificationResendLimiter, passwordResetLimiter, emailVerificationSender, passwordResetEmailSender,
                new PasswordPolicy(), registrationGate, clock, transactions, Duration.ofDays(30), Duration.ofDays(90),
                Duration.ofHours(24), Duration.ofHours(1), raw -> "next-" + raw, REFRESH_REUSE_GRACE, meters,
                registrationInvites, registrationMailLimiter, noticeSender, LoginThrottleTestKeys.CURRENT,
                enumerationSafe);
        built.useAdminAudit(org.mockito.Mockito.mock(com.parkio.auth.application.admin.AdminAuditRecorder.class));
        built.useLimits(mailBudget, client -> {
            registrationClients.add(client);
            return registrationClientWait;
        });
        return built;
    }

    @Test
    void registerCreatesPendingUserWithVerificationTokenAndOutboxEvent() {
        RegisterResult result = service.register(new RegisterCommand("New.User@Example.com ", VALID_PASSWORD));

        assertThat(result.user().email()).isEqualTo("new.user@example.com");
        assertThat(result.user().status()).isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
        assertThat(result.user().emailVerified()).isFalse();
        assertThat(result.user().emailVerificationTokenHash()).isNotBlank();
        assertThat(result.verificationExpiresAt()).isEqualTo(NOW.plus(Duration.ofHours(24)));
        assertThat(authUsers.findByEmail("new.user@example.com")).isPresent();
        assertThat(refreshTokens.findByTokenHash(result.user().emailVerificationTokenHash())).isEmpty();
        assertThat(emailVerificationSender.tokenFor("new.user@example.com")).isNotBlank();
        assertThat(outbox.events).singleElement()
                .extracting(UserRegisteredEvent::email).isEqualTo("new.user@example.com");
    }

    /** user-service starts the profile in the language chosen at registration, so the event names it. */
    @Test
    void registrationEventCarriesTheChosenLanguage() {
        service.register(new RegisterCommand("event-locale@example.com", VALID_PASSWORD, EmailLocale.EN));

        assertThat(new ObjectMapper().registerModule(new JavaTimeModule())
                        .valueToTree(outbox.events.get(0)).path("locale").asText())
                .isEqualTo("en");
    }

    /** D-D1 (this test said 409 EMAIL_ALREADY_EXISTS before): the undo switch still answers that way. */
    @Test
    void registerRejectsDuplicateEmailWhenEnumerationSafetyIsOff() {
        service = buildService(RegistrationMode.OPEN, false, false);
        service.register(new RegisterCommand("dup@example.com", VALID_PASSWORD));

        assertThatThrownBy(() -> service.register(new RegisterCommand("DUP@example.com", VALID_PASSWORD)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.EMAIL_ALREADY_EXISTS);
        assertThat(mailBudget.counted).as("only the first registration sent a mail").containsExactly("dup@example.com");
    }

    /**
     * D-D1: registering a verified account's address answers like a new registration (same shape, a random id),
     * changes nothing, and mails the owner a notice in the account's language instead of a link.
     */
    @Test
    void registeringAVerifiedAddressLooksLikeANewRegistrationAndNotifiesTheOwner() {
        registerVerified("owner@example.com");
        AuthUser before = authUsers.findByEmail("owner@example.com").orElseThrow();
        String passwordHash = before.passwordHash();
        int events = outbox.events.size();

        RegisterResult existing = service.register(
                new RegisterCommand("Owner@Example.com", NEW_PASSWORD, EmailLocale.EN));
        RegisterResult fresh = service.register(
                new RegisterCommand("newcomer@example.com", NEW_PASSWORD, EmailLocale.EN));

        assertThat(existing.user().id()).isNotEqualTo(before.id());
        assertThat(authUsers.findById(existing.user().id())).isEmpty();
        assertThat(UserView.of(existing)).isEqualTo(UserView.of(fresh).withEmail("owner@example.com"));
        assertThat(existing.verificationExpiresAt()).isEqualTo(fresh.verificationExpiresAt());
        assertThat(authUsers.findByEmail("owner@example.com").orElseThrow().passwordHash()).isEqualTo(passwordHash);
        assertThat(outbox.events).hasSize(events + 1);
        assertThat(noticeSender.sendCount("owner@example.com")).isEqualTo(1);
        assertThat(noticeSender.locales.get("owner@example.com")).isEqualTo(EmailLocale.TR);
        assertThat(emailVerificationSender.sendCount("owner@example.com")).isEqualTo(1); // the original link only
    }

    /** The parts of the answer a caller sees (UserResponse) plus whether the answer is a stored account. */
    private record UserView(String email, String status, List<String> roles) {
        static UserView of(RegisterResult result) {
            return new UserView(result.user().email(), result.user().status().name(),
                    result.user().roles().stream().map(role -> role.name().name()).toList());
        }

        UserView withEmail(String other) {
            return new UserView(other, status, roles);
        }
    }

    /** D-D1: within the cooldown a repeated registration of an address mails nothing, whichever path it takes. */
    @Test
    void theRegistrationCooldownHoldsEveryMailOfAnAddress() {
        registerVerified("cooled@example.com");
        registrationMailLimiter.blocked.add("cooled@example.com");
        registrationMailLimiter.blocked.add("cooled-new@example.com");

        service.register(new RegisterCommand("cooled@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("cooled-new@example.com", VALID_PASSWORD));

        assertThat(noticeSender.sendCount("cooled@example.com")).isZero();
        assertThat(emailVerificationSender.sendCount("cooled-new@example.com")).isZero();
        assertThat(authUsers.findByEmail("cooled-new@example.com")).isPresent();
    }

    /** D-D1: an account being erased gets no mail and keeps its state. */
    @Test
    void registeringTheAddressOfAnAccountBeingErasedSendsNothing() {
        AuthUser erasing = new AuthUser(UUID.randomUUID(), "erasing@example.com", passwordHasher.hash(VALID_PASSWORD),
                AuthUserStatus.ERASURE_IN_PROGRESS, null, Set.of(USER_ROLE), NOW, 0L);
        authUsers.save(erasing);

        RegisterResult result = service.register(new RegisterCommand("erasing@example.com", VALID_PASSWORD));

        assertThat(result.user().status()).isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
        assertThat(result.user().id()).isNotEqualTo(erasing.id());
        assertThat(noticeSender.sendCount("erasing@example.com")).isZero();
        assertThat(emailVerificationSender.sendCount("erasing@example.com")).isZero();
        assertThat(mailBudget.counted).as("no mail went out, so none counts").isEmpty();
        assertThat(authUsers.findById(erasing.id()).orElseThrow().status())
                .isEqualTo(AuthUserStatus.ERASURE_IN_PROGRESS);
    }

    /**
     * D-D3 amendment, test 1: X registers the owner's address first (link L1 goes to the owner's mailbox), the
     * owner registers second with another password. Nobody's password is kept: the mail is a choose-a-password
     * reset link, L1 fails, neither password signs in, and the reset verifies the account with the owner's choice.
     */
    @Test
    void aStrangerFirstAndTheOwnerSecondEndWithNoPasswordUntilTheOwnerChoosesOne() {
        RegisterResult stranger = service.register(new RegisterCommand("victim@example.com", VALID_PASSWORD));
        String strangerLink = emailVerificationSender.tokenFor("victim@example.com");

        service.register(new RegisterCommand("victim@example.com", NEW_PASSWORD, EmailLocale.EN));

        String finishLink = passwordResetEmailSender.finishTokenFor("victim@example.com");
        assertThat(finishLink).isNotBlank();
        assertThat(emailVerificationSender.sendCount("victim@example.com")).isEqualTo(1); // L1 only
        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(strangerLink)))
                .isInstanceOf(AuthException.class);
        assertSignInRefused("victim@example.com", VALID_PASSWORD);
        assertSignInRefused("victim@example.com", NEW_PASSWORD);
        AuthUser cleared = authUsers.findByEmail("victim@example.com").orElseThrow();
        assertThat(cleared.id()).isEqualTo(stranger.user().id());
        assertThat(cleared.hasUsablePassword()).isFalse();
        assertThat(cleared.preferredLocale()).isEqualTo(EmailLocale.EN);
        assertThat(passwordResetEmailSender.localeFor("victim@example.com")).isEqualTo(EmailLocale.EN);
        assertThat(outbox.restarted).singleElement().satisfies(event -> {
            assertThat(event.userId()).isEqualTo(stranger.user().id());
            assertThat(event.displayName()).isNull();
            assertThat(event.locale()).isEqualTo("en");
        });

        service.resetPassword(new ResetPasswordCommand(finishLink, THIRD_PASSWORD));

        AuthUser owned = authUsers.findByEmail("victim@example.com").orElseThrow();
        assertThat(owned.emailVerified()).isTrue();
        assertThat(service.login(new LoginCommand("victim@example.com", THIRD_PASSWORD, CLIENT)).user().id())
                .isEqualTo(stranger.user().id());
        assertSignInRefused("victim@example.com", VALID_PASSWORD);
        assertSignInRefused("victim@example.com", NEW_PASSWORD);
    }

    /** D-D3 amendment, test 2: the owner first, X second: the same outcome; the owner's earlier link fails. */
    @Test
    void theOwnerFirstAndAStrangerSecondEndTheSameWay() {
        service.register(new RegisterCommand("owner-first@example.com", NEW_PASSWORD));
        String ownerLink = emailVerificationSender.tokenFor("owner-first@example.com");

        service.register(new RegisterCommand("owner-first@example.com", VALID_PASSWORD, EmailLocale.TR, null,
                "Not The Owner"));

        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(ownerLink)))
                .isInstanceOf(AuthException.class);
        assertSignInRefused("owner-first@example.com", NEW_PASSWORD);
        assertSignInRefused("owner-first@example.com", VALID_PASSWORD);
        assertThat(outbox.restarted).singleElement().extracting(event -> event.displayName()).isNull();
        String finishLink = passwordResetEmailSender.finishTokenFor("owner-first@example.com");

        service.resetPassword(new ResetPasswordCommand(finishLink, THIRD_PASSWORD));

        assertThat(service.login(new LoginCommand("owner-first@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
        assertSignInRefused("owner-first@example.com", VALID_PASSWORD);
    }

    /**
     * D-D3 amendment (a), test 3: the same password again with a live link sends a fresh link only; the password
     * stays, so the fresh link verifies and the password signs in. The name and language reach user-service.
     */
    @Test
    void theSamePasswordAgainWithALiveLinkSendsAFreshLinkAndKeepsThePassword() {
        RegisterResult first = service.register(new RegisterCommand("pending@example.com", VALID_PASSWORD));
        String firstLink = emailVerificationSender.tokenFor("pending@example.com");
        String hash = authUsers.findById(first.user().id()).orElseThrow().passwordHash();

        RegisterResult second = service.register(
                new RegisterCommand("pending@example.com", VALID_PASSWORD, EmailLocale.EN, null, "Ada"));

        String secondLink = emailVerificationSender.tokenFor("pending@example.com");
        assertThat(secondLink).isNotEqualTo(firstLink);
        assertThat(second.user().id()).isNotEqualTo(first.user().id());
        AuthUser stored = authUsers.findById(first.user().id()).orElseThrow();
        assertThat(stored.passwordHash()).isEqualTo(hash);
        assertThat(stored.preferredLocale()).isEqualTo(EmailLocale.EN);
        assertThat(passwordResetEmailSender.finishTokenFor("pending@example.com")).isNull();
        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(firstLink)))
                .isInstanceOf(AuthException.class);
        assertThat(service.verifyEmail(new VerifyEmailCommand(secondLink)).id()).isEqualTo(first.user().id());
        assertThat(service.login(new LoginCommand("pending@example.com", VALID_PASSWORD, CLIENT)).user().id())
                .isEqualTo(first.user().id());
        assertThat(outbox.events).hasSize(1);
        assertThat(outbox.restarted).singleElement().satisfies(event -> {
            assertThat(event.displayName()).isEqualTo("Ada");
            assertThat(event.locale()).isEqualTo("en");
        });
    }

    /**
     * D-D3 amendment (a), test 4: the same password with an expired link takes the account over (new link, same
     * id); the typed name and language reach user-service.
     */
    @Test
    void theSamePasswordAfterTheLinkExpiredTakesTheAccountOver() {
        RegisterResult first = service.register(new RegisterCommand("lapsed@example.com", VALID_PASSWORD));
        clock.advance(Duration.ofHours(25));

        RegisterResult second = service.register(
                new RegisterCommand("lapsed@example.com", VALID_PASSWORD, EmailLocale.EN, null, "  Ada  "));

        AuthUser stored = authUsers.findByEmail("lapsed@example.com").orElseThrow();
        assertThat(stored.id()).isEqualTo(first.user().id());
        assertThat(second.user().id()).isNotEqualTo(first.user().id()); // the answer shows no stored id
        assertThat(passwordHasher.matches(VALID_PASSWORD, stored.passwordHash())).isTrue();
        assertThat(stored.preferredLocale()).isEqualTo(EmailLocale.EN);
        assertThat(emailVerificationSender.sendCount("lapsed@example.com")).isEqualTo(2);
        service.verifyEmail(new VerifyEmailCommand(emailVerificationSender.tokenFor("lapsed@example.com")));
        assertThat(service.login(new LoginCommand("lapsed@example.com", VALID_PASSWORD, CLIENT)).user().id())
                .isEqualTo(first.user().id());
        assertThat(outbox.events).hasSize(1);
        assertThat(outbox.restarted).singleElement().satisfies(event -> {
            assertThat(event.userId()).isEqualTo(first.user().id());
            assertThat(event.displayName()).isEqualTo("Ada");
            assertThat(event.locale()).isEqualTo("en");
        });
    }

    /** D-D3 amendment (b): another password after the link expired clears the account as well (no takeover). */
    @Test
    void anotherPasswordAfterTheLinkExpiredClearsTheAccount() {
        service.register(new RegisterCommand("lapsed-other@example.com", VALID_PASSWORD));
        clock.advance(Duration.ofHours(25));

        service.register(new RegisterCommand("lapsed-other@example.com", NEW_PASSWORD));

        assertThat(authUsers.findByEmail("lapsed-other@example.com").orElseThrow().hasUsablePassword()).isFalse();
        assertThat(passwordResetEmailSender.finishTokenFor("lapsed-other@example.com")).isNotBlank();
        assertThat(emailVerificationSender.sendCount("lapsed-other@example.com")).isEqualTo(1);
    }

    /** D-D3 amendment (b), test 5: inside the mail cooldown the account is cleared without a mail; forgot-password finishes it. */
    @Test
    void insideTheMailCooldownTheAccountIsClearedWithoutAMailAndForgotPasswordFinishesIt() {
        service.register(new RegisterCommand("cooling@example.com", VALID_PASSWORD));
        registrationMailLimiter.blocked.add("cooling@example.com");

        service.register(new RegisterCommand("cooling@example.com", NEW_PASSWORD));

        assertThat(authUsers.findByEmail("cooling@example.com").orElseThrow().hasUsablePassword()).isFalse();
        assertThat(passwordResetEmailSender.finishTokenFor("cooling@example.com")).isNull();
        assertThat(passwordResetEmailSender.tokenFor("cooling@example.com")).isNull();
        assertThat(emailVerificationSender.sendCount("cooling@example.com")).isEqualTo(1);
        assertSignInRefused("cooling@example.com", VALID_PASSWORD);

        service.forgotPassword(new ForgotPasswordCommand("cooling@example.com"), Runnable::run);
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.tokenFor("cooling@example.com"), THIRD_PASSWORD));

        assertThat(authUsers.findByEmail("cooling@example.com").orElseThrow().emailVerified()).isTrue();
        assertThat(service.login(new LoginCommand("cooling@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /**
     * D-D3 amendment 00:30Z: "another password" on an account that already has no usable password cancels
     * nothing. Inside the mail cooldown nothing is mailed and the owner's earlier finish link still finishes.
     */
    @Test
    void anotherPasswordAgainInsideTheCooldownLeavesTheOwnersEarlierLinkUsable() {
        service.register(new RegisterCommand("again-cool@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("again-cool@example.com", NEW_PASSWORD));
        String ownersLink = passwordResetEmailSender.finishTokenFor("again-cool@example.com");
        registrationMailLimiter.blocked.add("again-cool@example.com");

        service.register(new RegisterCommand("again-cool@example.com", VALID_PASSWORD));

        assertThat(passwordResetEmailSender.finishTokenFor("again-cool@example.com")).isEqualTo(ownersLink);
        service.resetPassword(new ResetPasswordCommand(ownersLink, THIRD_PASSWORD));
        assertThat(authUsers.findByEmail("again-cool@example.com").orElseThrow().emailVerified()).isTrue();
        assertThat(service.login(new LoginCommand("again-cool@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
        assertSignInRefused("again-cool@example.com", VALID_PASSWORD);
    }

    /**
     * D-D3 amendment 00:30Z: after the cooldown "another password" again sends a fresh finish link and the
     * owner's earlier one keeps working until it expires; either finishes the registration.
     */
    @Test
    void anotherPasswordAgainAfterTheCooldownSendsAFreshLinkAndTheEarlierOneStillFinishes() {
        service.register(new RegisterCommand("again-late@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("again-late@example.com", NEW_PASSWORD));
        String ownersLink = passwordResetEmailSender.finishTokenFor("again-late@example.com");

        service.register(new RegisterCommand("again-late@example.com", VALID_PASSWORD));

        String freshLink = passwordResetEmailSender.finishTokenFor("again-late@example.com");
        assertThat(freshLink).isNotBlank().isNotEqualTo(ownersLink);
        service.checkResetToken(ownersLink);
        service.resetPassword(new ResetPasswordCommand(ownersLink, THIRD_PASSWORD));
        assertThat(service.login(new LoginCommand("again-late@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(freshLink, NEW_PASSWORD)))
                .isInstanceOf(AuthException.class);
    }

    /** D-D3 amendment (c), test 6: a verification resend for a cleared account sends the choose-a-password mail. */
    @Test
    void aResendForAClearedAccountSendsTheChooseAPasswordMail() {
        service.register(new RegisterCommand("resend-cleared@example.com", VALID_PASSWORD));
        registrationMailLimiter.blocked.add("resend-cleared@example.com");
        service.register(new RegisterCommand("resend-cleared@example.com", NEW_PASSWORD));

        service.resendVerification(new ResendVerificationCommand("resend-cleared@example.com"), Runnable::run);

        String finishLink = passwordResetEmailSender.finishTokenFor("resend-cleared@example.com");
        assertThat(finishLink).isNotBlank();
        assertThat(emailVerificationSender.sendCount("resend-cleared@example.com")).isEqualTo(1);
        AuthUser cleared = authUsers.findByEmail("resend-cleared@example.com").orElseThrow();
        assertThat(cleared.emailVerificationTokenHash()).isNull();
        service.resetPassword(new ResetPasswordCommand(finishLink, THIRD_PASSWORD));
        assertThat(service.login(new LoginCommand("resend-cleared@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /**
     * D-D3 amendment (d), test 7: every registration path makes exactly one password comparison (with the
     * account's hash or the dummy), and sign-in for a cleared account compares with the dummy, like a wrong one.
     */
    @Test
    void everyRegistrationPathComparesOnePasswordAndAClearedAccountSignsInAtTheWrongPasswordPace() {
        registerVerified("verified-pace@example.com");
        service.register(new RegisterCommand("live-pace@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("cleared-pace@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("cleared-pace@example.com", NEW_PASSWORD));
        authUsers.save(new AuthUser(UUID.randomUUID(), "erasing-pace@example.com",
                passwordHasher.hash(VALID_PASSWORD), AuthUserStatus.ERASURE_IN_PROGRESS, null, Set.of(USER_ROLE),
                NOW, 0L));

        String[][] paths = {
                {"new-pace@example.com", VALID_PASSWORD},
                {"verified-pace@example.com", VALID_PASSWORD},
                {"live-pace@example.com", VALID_PASSWORD},
                {"live-pace@example.com", NEW_PASSWORD},
                {"cleared-pace@example.com", THIRD_PASSWORD},
                {"erasing-pace@example.com", VALID_PASSWORD},
        };
        for (String[] path : paths) {
            int before = passwordHasher.comparisons();
            service.register(new RegisterCommand(path[0], path[1]));
            assertThat(passwordHasher.comparisons() - before).as(path[0]).isEqualTo(1);
        }

        int beforeLogin = passwordHasher.comparedWithoutAccount.size();
        assertThatThrownBy(() -> service.login(new LoginCommand("cleared-pace@example.com", THIRD_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
        assertThat(passwordHasher.comparedWithoutAccount.size() - beforeLogin).isEqualTo(1);
    }

    private void assertSignInRefused(String email, String password) {
        assertThatThrownBy(() -> service.login(new LoginCommand(email, password, OTHER_CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
    }

    /** D-D5: the optional display name travels in UserRegistered. */
    @Test
    void theDisplayNameGivenAtRegistrationIsInTheEvent() {
        service.register(new RegisterCommand("named@example.com", VALID_PASSWORD, EmailLocale.TR, null, "  Ada  "));
        service.register(new RegisterCommand("unnamed@example.com", VALID_PASSWORD, EmailLocale.TR, null, " "));

        assertThat(outbox.events).extracting(UserRegisteredEvent::displayName).containsExactly("Ada", null);
    }

    @Test
    void registerAssignsUserRole() {
        RegisterResult result = service.register(new RegisterCommand("roles@example.com", VALID_PASSWORD));

        assertThat(result.user().roles()).extracting(r -> r.name().name()).containsExactly("USER");
    }

    @Test
    void registerRejectsWhenRegistrationClosed() {
        service = buildService(RegistrationMode.CLOSED, false);

        assertThatThrownBy(() -> service.register(new RegisterCommand("closed@example.com", VALID_PASSWORD)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_CLOSED);
    }

    @Test
    void registerRequiresInviteWhenInviteModeEnabled() {
        service = buildService(RegistrationMode.INVITE, false);

        assertThatThrownBy(() -> service.register(new RegisterCommand("invite@example.com", VALID_PASSWORD)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_REQUIRED);
    }

    @Test
    void registerRejectsInvalidInviteToken() {
        service = buildService(RegistrationMode.INVITE, false);

        assertThatThrownBy(() -> service.register(
                        new RegisterCommand("invite@example.com", VALID_PASSWORD, EmailLocale.TR, "bad-token")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_INVALID);
    }

    /** D-D4 (this test said the invite was spent at registration): reserved now, spent at verification. */
    @Test
    void anInviteIsReservedAtRegistrationAndSpentAtVerification() {
        service = buildService(RegistrationMode.INVITE, false);
        String rawInvite = "invite-token-1";
        seedInvite(rawInvite);

        RegisterResult result = service.register(
                new RegisterCommand("invite@example.com", VALID_PASSWORD, EmailLocale.TR, rawInvite));

        assertThat(result.user().email()).isEqualTo("invite@example.com");
        assertThat(registrationInvites.reservedFor(refreshTokenHasher.hash(rawInvite))).isEqualTo(result.user().id());
        assertThat(registrationInvites.spent(refreshTokenHasher.hash(rawInvite))).isFalse();

        service.verifyEmail(new VerifyEmailCommand(emailVerificationSender.tokenFor("invite@example.com")));

        assertThat(registrationInvites.spent(refreshTokenHasher.hash(rawInvite))).isTrue();
        assertThatThrownBy(() -> service.register(
                        new RegisterCommand("second@example.com", VALID_PASSWORD, EmailLocale.TR, rawInvite)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_INVALID);
    }

    /**
     * D-D4: "one invite admits at most one verified account". A second registration with the invite takes it
     * from the first, unverified account, whose link stops working; the second account verifies and spends it.
     */
    @Test
    void oneInviteAdmitsAtMostOneVerifiedAccount() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-shared");
        service.register(new RegisterCommand("first@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-shared"));
        String firstLink = emailVerificationSender.tokenFor("first@example.com");

        RegisterResult second = service.register(
                new RegisterCommand("second@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-shared"));

        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(firstLink)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        service.verifyEmail(new VerifyEmailCommand(emailVerificationSender.tokenFor("second@example.com")));
        assertThat(authUsers.findById(second.user().id()).orElseThrow().emailVerified()).isTrue();
        assertThat(authUsers.findByEmail("first@example.com").orElseThrow().emailVerified()).isFalse();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-shared"))).isTrue();
    }

    /**
     * D-D4: "registering an existing address leaves the invite untouched": not spent, not reserved for the
     * existing account. And the caller cannot tell the paths apart: in both the caller's own earlier registration
     * with the invite loses it, the answer has the same shape, and the invite stays usable.
     */
    @Test
    void registeringAnExistingAddressWithAnInviteIsIndistinguishableFromANewOne() {
        service = buildService(RegistrationMode.OPEN, false);
        registerVerified("member@example.com");
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-a");
        seedInvite("invite-b");
        service.register(new RegisterCommand("probe-a@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-a"));
        service.register(new RegisterCommand("probe-b@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-b"));
        String probeA = emailVerificationSender.tokenFor("probe-a@example.com");
        String probeB = emailVerificationSender.tokenFor("probe-b@example.com");

        RegisterResult existing = service.register(
                new RegisterCommand("member@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-a"));
        RegisterResult fresh = service.register(
                new RegisterCommand("stranger@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-b"));

        assertThat(UserView.of(existing)).isEqualTo(UserView.of(fresh).withEmail("member@example.com"));
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-a"))).isFalse();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-b"))).isFalse();
        assertThat(registrationInvites.reservedFor(refreshTokenHasher.hash("invite-a"))).isNull();
        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(probeA))).isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(probeB))).isInstanceOf(AuthException.class);
        assertThat(noticeSender.sendCount("member@example.com")).isEqualTo(1);
        assertThat(emailVerificationSender.sendCount("stranger@example.com")).isEqualTo(1);
        // Both invites can still be used by someone else.
        service.register(new RegisterCommand("later-a@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-a"));
        service.register(new RegisterCommand("later-b@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-b"));
    }

    /** D-D4: an account registered before invites were reserved (no invite recorded) still verifies. */
    @Test
    void anAccountRegisteredBeforeReservationsStillVerifies() {
        service = buildService(RegistrationMode.INVITE, false);
        AuthUser legacy = AuthUser.register("legacy@example.com", passwordHasher.hash(VALID_PASSWORD),
                refreshTokenHasher.hash("legacy-link"), NOW.plus(Duration.ofHours(24)), NOW, EmailLocale.TR,
                Set.of(USER_ROLE), NOW);
        authUsers.save(legacy);

        assertThat(service.verifyEmail(new VerifyEmailCommand("legacy-link")).emailVerified()).isTrue();
    }

    /**
     * #994 review N4 and S1, D-D4 with path (b): in invite mode another password with another invite clears the
     * account, which keeps its own live reservation; the caller's invite is not reserved for it. The owner's
     * finish link then spends the owner's invite, and the caller's stays free.
     */
    @Test
    void inInviteModeAnotherPasswordClearsTheAccountAndItKeepsItsOwnInvite() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-owner");
        seedInvite("invite-stranger");
        RegisterResult owner = service.register(
                new RegisterCommand("invited@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-owner"));

        service.register(new RegisterCommand("invited@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-stranger"));

        AuthUser cleared = authUsers.findByEmail("invited@example.com").orElseThrow();
        assertThat(cleared.hasUsablePassword()).isFalse();
        assertThat(registrationInvites.reservedFor(refreshTokenHasher.hash("invite-owner")))
                .isEqualTo(owner.user().id());
        assertThat(registrationInvites.reservedFor(refreshTokenHasher.hash("invite-stranger"))).isNull();

        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.finishTokenFor("invited@example.com"), THIRD_PASSWORD));

        assertThat(authUsers.findByEmail("invited@example.com").orElseThrow().emailVerified()).isTrue();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-owner"))).isTrue();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-stranger"))).isFalse();
        assertThat(service.login(new LoginCommand("invited@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /**
     * #994 review S1: X registers the owner's unverified address with another password and X's invite, then spends
     * that invite on an address of X's own, and repeats. The owner's finish link, forgot-password, the resend and
     * an operator's resend all still work: the account kept the owner's invite throughout.
     */
    @Test
    void anInviteHolderCannotStripTheOwnersFinishLink() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-owner-s1");
        seedInvite("invite-x-s1");
        service.register(new RegisterCommand("owner-s1@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-owner-s1"));
        service.register(new RegisterCommand("owner-s1@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-s1"));
        String finish = passwordResetEmailSender.finishTokenFor("owner-s1@example.com");
        service.register(new RegisterCommand("x-own-s1@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-s1"));
        service.register(new RegisterCommand("owner-s1@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-s1"));
        service.register(new RegisterCommand("x-own-s1@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-s1"));

        service.checkResetToken(finish);
        service.resendVerification(new ResendVerificationCommand("owner-s1@example.com"), Runnable::run);
        assertThat(passwordResetEmailSender.finishTokenFor("owner-s1@example.com")).isNotEqualTo(finish);
        service.resendVerificationForUser(authUsers.findByEmail("owner-s1@example.com").orElseThrow());
        service.forgotPassword(new ForgotPasswordCommand("owner-s1@example.com"), Runnable::run);
        String reset = passwordResetEmailSender.tokenFor("owner-s1@example.com");
        assertThat(reset).isNotBlank();
        service.resetPassword(new ResetPasswordCommand(reset, THIRD_PASSWORD));

        assertThat(service.login(new LoginCommand("owner-s1@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-owner-s1"))).isTrue();
    }

    /**
     * #994 review S1b, an account registered without an invite (before invites were required, or by an image older
     * than auth V32): another password clears it, but it takes no invite, so the caller's invite stays unreserved
     * and the owner finishes as before (D-D4 made exact: registering an existing address reserves nothing for it).
     */
    @Test
    void anAccountWithoutAnInviteTakesNoneAndTheOwnerFinishes() {
        service.register(new RegisterCommand("open-first@example.com", VALID_PASSWORD));
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-x-open");

        service.register(new RegisterCommand("open-first@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-open"));
        service.register(new RegisterCommand("open-first@example.com", THIRD_PASSWORD, EmailLocale.TR, "invite-x-open"));

        AuthUser cleared = authUsers.findByEmail("open-first@example.com").orElseThrow();
        assertThat(cleared.hasUsablePassword()).isFalse();
        assertThat(cleared.registrationInviteId()).isNull();
        assertThat(registrationInvites.reservedFor(refreshTokenHasher.hash("invite-x-open"))).isNull();
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.finishTokenFor("open-first@example.com"), THIRD_PASSWORD));
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-x-open"))).isFalse();
        assertThat(service.login(new LoginCommand("open-first@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /**
     * #994 review S1b, the reviewer's scenario: X clears an account that has no invite, then spends X's invite on an
     * address of X's own. The owner's finish link, forgot-password and the operator's resend still work, and the
     * latest link finishes the account.
     */
    @Test
    void anInviteHolderCannotStripAnAccountThatHasNoInvite() {
        service.register(new RegisterCommand("open-strip@example.com", VALID_PASSWORD));
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-x-strip");
        service.register(new RegisterCommand("open-strip@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-strip"));
        String finish = passwordResetEmailSender.finishTokenFor("open-strip@example.com");
        assertThat(finish).isNotBlank();

        service.register(new RegisterCommand("x-own-strip@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-strip"));
        // Checked here as well: the next registration with the owner's address would bring the link back.
        service.checkResetToken(finish);
        service.register(new RegisterCommand("open-strip@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-strip"));

        service.checkResetToken(finish);
        service.forgotPassword(new ForgotPasswordCommand("open-strip@example.com"), Runnable::run);
        assertThat(passwordResetEmailSender.tokenFor("open-strip@example.com")).isNotBlank();
        AuthUser cleared = authUsers.findByEmail("open-strip@example.com").orElseThrow();
        service.resendVerificationForUser(cleared);
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.finishTokenFor("open-strip@example.com"), THIRD_PASSWORD));
        assertThat(service.login(new LoginCommand("open-strip@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /**
     * #994 review S1b, the residual of the X-first order: X registered the owner's address first, so X's invite is
     * the account's own. After the owner's registration clears it, X spending that invite elsewhere stops the
     * owner's finish link once; one registration with the owner's own invite brings it back for good.
     */
    @Test
    void inTheStrangerFirstOrderOneRegistrationOfTheOwnersInviteRecoversForGood() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-owner-xf");
        seedInvite("invite-x-xf");
        service.register(new RegisterCommand("owner-xf@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-xf"));
        service.register(new RegisterCommand("owner-xf@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-owner-xf"));
        String finish = passwordResetEmailSender.finishTokenFor("owner-xf@example.com");
        service.register(new RegisterCommand("x-own-xf@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-xf"));
        assertThatThrownBy(() -> service.checkResetToken(finish)).isInstanceOf(AuthException.class);

        service.register(new RegisterCommand("owner-xf@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-owner-xf"));
        service.register(new RegisterCommand("owner-xf@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-xf"));
        service.register(new RegisterCommand("x-own-xf@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-x-xf"));

        service.resetPassword(new ResetPasswordCommand(finish, THIRD_PASSWORD));
        assertThat(service.login(new LoginCommand("owner-xf@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-owner-xf"))).isTrue();
    }

    /**
     * #994 review N5: a registration chosen as a deadlock victim runs once more in a new transaction, with the
     * address's mail slot it already took: one answer, one mail, one slot.
     */
    @Test
    void aRegistrationThatLosesADeadlockRunsOnceMoreWithItsMailSlot() {
        service.register(new RegisterCommand("deadlock-once@example.com", VALID_PASSWORD));
        registrationMailLimiter.asked.clear();
        authUsers.deadlocksLeft = 1;

        RegisterResult result = service.register(new RegisterCommand("deadlock-once@example.com", NEW_PASSWORD));

        assertThat(result).isNotNull();
        assertThat(authUsers.deadlocksLeft).isZero();
        assertThat(registrationMailLimiter.asked).containsEntry("deadlock-once@example.com", 1);
        AuthUser cleared = authUsers.findByEmail("deadlock-once@example.com").orElseThrow();
        assertThat(cleared.hasUsablePassword()).isFalse();
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.finishTokenFor("deadlock-once@example.com"), THIRD_PASSWORD));
        assertThat(service.login(new LoginCommand("deadlock-once@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /** #994 review N5: a second deadlock in a row is not retried; the error reaches the caller and nothing is mailed. */
    @Test
    void aSecondDeadlockInARowReachesTheCaller() {
        service.register(new RegisterCommand("deadlock-twice@example.com", VALID_PASSWORD));
        authUsers.deadlocksLeft = 2;

        assertThatThrownBy(() -> service.register(new RegisterCommand("deadlock-twice@example.com", NEW_PASSWORD)))
                .isInstanceOf(org.springframework.dao.PessimisticLockingFailureException.class);

        assertThat(authUsers.deadlocksLeft).isZero();
        assertThat(passwordResetEmailSender.finishTokenFor("deadlock-twice@example.com")).isNull();
        assertThat(authUsers.findByEmail("deadlock-twice@example.com").orElseThrow().hasUsablePassword()).isTrue();
    }

    /** #994 review N4, D-D3 amendment (c): an operator's resend for a cleared account sends the finish link. */
    @Test
    void anOperatorsResendForAClearedAccountSendsTheChooseAPasswordMail() {
        service.register(new RegisterCommand("admin-cleared@example.com", VALID_PASSWORD));
        registrationMailLimiter.blocked.add("admin-cleared@example.com");
        service.register(new RegisterCommand("admin-cleared@example.com", NEW_PASSWORD));

        service.resendVerificationForUser(authUsers.findByEmail("admin-cleared@example.com").orElseThrow());

        String finishLink = passwordResetEmailSender.finishTokenFor("admin-cleared@example.com");
        assertThat(finishLink).isNotBlank();
        assertThat(emailVerificationSender.sendCount("admin-cleared@example.com")).isEqualTo(1);
        service.resetPassword(new ResetPasswordCommand(finishLink, THIRD_PASSWORD));
        assertThat(service.login(new LoginCommand("admin-cleared@example.com", THIRD_PASSWORD, CLIENT))).isNotNull();
    }

    /**
     * #994 review N6: when a cleared account cannot reset (its invite went to another registration), an operator's
     * resend sends nothing and says so, instead of reporting a mail that never went out.
     */
    @Test
    void anOperatorsResendForAClearedAccountThatCannotResetIsRefused() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-moved");
        service.register(new RegisterCommand("moved@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-moved"));
        service.register(new RegisterCommand("moved@example.com", NEW_PASSWORD, EmailLocale.TR, "invite-moved"));
        service.register(new RegisterCommand("taker@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-moved"));
        AuthUser cleared = authUsers.findByEmail("moved@example.com").orElseThrow();
        assertThat(cleared.hasUsablePassword()).isFalse();
        String before = passwordResetEmailSender.finishTokenFor("moved@example.com");

        assertThatThrownBy(() -> service.resendVerificationForUser(cleared))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_ADMIN_ACTION);
        assertThat(passwordResetEmailSender.finishTokenFor("moved@example.com")).isEqualTo(before);
        // #994 review N2: nothing was sent, so the resend cooldown taken for it is given back.
        assertThat(verificationResendLimiter.released).containsExactly("moved@example.com");
    }

    /**
     * #994 review N5: registration and reset take the invite's row lock before the account's, in INVITE mode, so
     * a registration with an account's own invite and that account's reset cannot deadlock.
     */
    @Test
    void registrationAndResetLockTheInviteBeforeTheAccount() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-order");
        authUsers.lockLog = registrationInvites.lockLog;

        registrationInvites.lockLog.clear();
        service.register(new RegisterCommand("order@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-order"));
        assertThat(registrationInvites.lockLog).containsSubsequence("invite", "user");
        assertThat(registrationInvites.lockLog.indexOf("invite")).isLessThan(registrationInvites.lockLog.indexOf("user"));

        service.forgotPassword(new ForgotPasswordCommand("order@example.com"), Runnable::run);
        registrationInvites.lockLog.clear();
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.tokenFor("order@example.com"), THIRD_PASSWORD));
        assertThat(registrationInvites.lockLog).contains("invite", "user");
        assertThat(registrationInvites.lockLog.indexOf("invite")).isLessThan(registrationInvites.lockLog.indexOf("user"));
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-order"))).isTrue();
    }

    private void seedInvite(String rawInvite) {
        registrationInvites.save(RegistrationInvite.issue(
                refreshTokenHasher.hash(rawInvite), NOW.plus(Duration.ofDays(7)), NOW, "operator"));
    }

    @Test
    void registerAllowsPriv001SyntheticEmailWhenBypassEnabled() {
        service = buildService(RegistrationMode.CLOSED, true);

        RegisterResult result = service.register(new RegisterCommand(
                "priv001a-abcdef@priv001a.parkio.invalid", VALID_PASSWORD));

        assertThat(result.user().email()).isEqualTo("priv001a-abcdef@priv001a.parkio.invalid");
    }

    @Test
    void loginSucceedsWithCorrectPassword() {
        registerVerified("user@example.com");

        AuthResult result = service.login(new LoginCommand("USER@example.com", VALID_PASSWORD, CLIENT));
        RefreshToken token = refreshTokens.findByTokenHash(refreshTokenHasher.hash(result.refreshToken()))
                .orElseThrow();

        assertThat(result.user().email()).isEqualTo("user@example.com");
        assertThat(result.accessToken()).isEqualTo("access-" + result.user().id());
        assertThat(result.refreshToken()).isNotBlank();
        assertThat(token.tokenFamilyId()).isNotNull();
        assertThat(token.parentTokenId()).isNull();
    }

    @Test
    void loginRejectsWrongPassword() {
        registerVerified("user@example.com");

        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
    }

    @Test
    void loginRejectsUnknownEmail() {
        assertThatThrownBy(() -> service.login(new LoginCommand("nobody@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
        // CL-F14.2: an unknown account still pays for one password comparison.
        assertThat(passwordHasher.comparedWithoutAccount).containsExactly(VALID_PASSWORD);
    }

    @Test
    void loginThrottlesTheClientAfterFiveFailuresWithGenericError() {
        registerVerified("user@example.com");

        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> service.login(new LoginCommand("USER@example.com", "wrong-password", CLIENT)))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
        }

        assertThatThrownBy(() -> service.login(new LoginCommand("USER@example.com", "wrong-password", CLIENT)))
                .isInstanceOf(LoginLockedException.class)
                .hasMessage(AuthErrorCode.INVALID_CREDENTIALS.defaultMessage())
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
        assertThat(loginFailures.retryAfter("user@example.com", CLIENT, NOW)).isEqualTo(Duration.ofSeconds(30));

        // Even the right password is refused while the pair waits, with the same generic shape.
        assertThatThrownBy(() -> service.login(new LoginCommand("USER@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(LoginLockedException.class)
                .hasMessage(AuthErrorCode.INVALID_CREDENTIALS.defaultMessage())
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
        // The refused attempt is not another failure: retrying during the wait does not escalate the tier.
        assertThat(failureCount("user@example.com", CLIENT)).isEqualTo(5);
    }

    /** CL-F15 acceptance: attacker failures from one client do not lock the user on another client. */
    @Test
    void failuresFromAnotherClientDoNotThrottleTheUser() {
        registerVerified("user@example.com");
        // The attacker waits out every delay, so all 20 failures count and its pair reaches the 1 h tier.
        failWaitingOutEachDelay("user@example.com", OTHER_CLIENT, 20);
        assertThat(failureCount("user@example.com", OTHER_CLIENT)).isEqualTo(20);
        assertThat(loginFailures.retryAfter("user@example.com", OTHER_CLIENT, clock.instant())).isEqualTo(Duration.ofHours(1));

        AuthResult result = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));

        assertThat(result.accessToken()).isNotBlank();
        // v2: the user's success clears only the user's pair; the account counter and the attacker's pair stay,
        // so the attacker gets no fresh budget from the owner's login.
        assertThat(accountFailureCount("user@example.com")).isEqualTo(20);
        assertThat(loginFailures.retryAfter("user@example.com", OTHER_CLIENT, clock.instant())).isEqualTo(Duration.ofHours(1));
    }

    private long failureCount(String email, String client) {
        return throttleStore.counter(loginFailures.pairFailuresKey(
                loginFailures.digest(email), loginFailures.digest(client)));
    }

    private long accountFailureCount(String email) {
        return throttleStore.counter(loginFailures.accountFailuresKey(loginFailures.digest(email)));
    }

    /** Wrong-password attempts from one client, each made only after that client's current delay has passed. */
    private void failWaitingOutEachDelay(String email, String client, int failures) {
        for (int i = 0; i < failures; i++) {
            Duration wait = loginFailures.retryAfter(email, client, clock.instant());
            if (!wait.isZero()) {
                clock.advance(wait.plusSeconds(1));
            }
            assertThatThrownBy(() -> service.login(new LoginCommand(email, "wrong-password", client)))
                    .isInstanceOf(AuthException.class);
        }
    }

    /** CL-F15 acceptance: brute force from one client is still throttled, progressively. */
    @Test
    void bruteForceFromOneClientIsThrottledProgressively() {
        registerVerified("user@example.com");
        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", OTHER_CLIENT)))
                    .isInstanceOf(AuthException.class);
        }
        assertThat(loginFailures.retryAfter("user@example.com", OTHER_CLIENT, NOW)).isEqualTo(Duration.ofSeconds(30));
        for (int i = 5; i < 10; i++) {
            clock.advance(Duration.ofSeconds(31));
            assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", OTHER_CLIENT)))
                    .isInstanceOf(AuthException.class);
        }
        assertThat(loginFailures.retryAfter("user@example.com", OTHER_CLIENT, clock.instant()))
                .isEqualTo(Duration.ofMinutes(5));
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", VALID_PASSWORD, OTHER_CLIENT)))
                .isInstanceOf(LoginLockedException.class);
    }

    /** Clients behind one shared address share a pair per account, and only per account. */
    @Test
    void sharedNatClientsShareOneBucketPerAccountOnly() {
        registerVerified("user@example.com");
        registerVerified("neighbour@example.com");
        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", CLIENT)))
                    .isInstanceOf(AuthException.class);
        }

        // Same account from the same address: throttled together (accepted residual, P3).
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(LoginLockedException.class);
        // Another account from the same address: unaffected.
        assertThat(service.login(new LoginCommand("neighbour@example.com", VALID_PASSWORD, CLIENT)).accessToken())
                .isNotBlank();
    }

    /** v2: the account tier delays the account's unknown clients; a client known for the account is not delayed. */
    @Test
    void accountTierDelaysUnknownClientsButNotAKnownClient() {
        registerVerified("user@example.com");
        String knownClient = "198.51.100.200";
        service.login(new LoginCommand("user@example.com", VALID_PASSWORD, knownClient));
        // 50 failures spread over 13 clients: no single client reaches its 5-failure tier.
        for (int i = 0; i < 50; i++) {
            String client = "203.0.113." + (10 + i / 4);
            assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", client)))
                    .isInstanceOf(AuthException.class);
        }
        assertThat(loginFailures.retryAfter("user@example.com", CLIENT, clock.instant()))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_FIRST_DELAY);
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(LoginLockedException.class);
        assertThat(service.login(new LoginCommand("user@example.com", VALID_PASSWORD, knownClient)).accessToken()).isNotBlank();

        clock.advance(LoginThrottlePolicy.ACCOUNT_FIRST_DELAY.plusSeconds(1));

        assertThat(service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT)).accessToken()).isNotBlank();
    }

    /**
     * v2 recovery: during a distributed attack that keeps the account's unknown clients waiting, the owner
     * resets the password from a new device and logs in from it at once, while the attack goes on.
     */
    @Test
    void passwordResetLetsTheOwnerInFromTheResettingDeviceDuringAnAttack() {
        registerVerified("owner@example.com");
        String newDevice = "2001:db8:77:1:0:0:0:0/64";
        // 200 attacker failures, one per address, each made once the account wait has passed (optimal timing).
        for (int i = 0; i < LoginThrottlePolicy.ACCOUNT_THIRD_CAP; i++) {
            String client = "203.0.113." + (i % 200);
            Duration wait = loginFailures.retryAfter("owner@example.com", client, clock.instant());
            if (!wait.isZero()) {
                clock.advance(wait);
            }
            assertThatThrownBy(() -> service.login(new LoginCommand("owner@example.com", "wrong-password", client)))
                    .isInstanceOf(AuthException.class);
        }
        assertThat(accountFailureCount("owner@example.com")).isEqualTo(LoginThrottlePolicy.ACCOUNT_THIRD_CAP);
        assertThatThrownBy(() -> service.login(new LoginCommand("owner@example.com", VALID_PASSWORD, newDevice)))
                .isInstanceOf(LoginLockedException.class);

        service.forgotPassword(new ForgotPasswordCommand("owner@example.com"), Runnable::run);
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.tokenFor("owner@example.com"), "FreshStrong123", newDevice));
        // The attack goes on and keeps the account wait set for unknown clients.
        clock.advance(LoginThrottlePolicy.ACCOUNT_THIRD_DELAY);
        assertThatThrownBy(() -> service.login(new LoginCommand("owner@example.com", "wrong-password", "192.0.2.9")))
                .isInstanceOf(LoginLockedException.class);
        assertThat(loginFailures.retryAfter("owner@example.com", "192.0.2.10", clock.instant()))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_THIRD_DELAY);

        assertThat(service.login(new LoginCommand("owner@example.com", "FreshStrong123", newDevice)).accessToken()).isNotBlank();
    }

    /** CL-F15 acceptance: a password reset clears every client's pair for the account (v2: the account counter stays). */
    @Test
    void passwordResetClearsEveryClientsCounters() {
        registerVerified("reset@example.com");
        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> service.login(new LoginCommand("reset@example.com", "wrong-password", OTHER_CLIENT)))
                    .isInstanceOf(AuthException.class);
        }
        assertThat(loginFailures.retryAfter("reset@example.com", OTHER_CLIENT, NOW)).isEqualTo(Duration.ofSeconds(30));

        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("reset@example.com");
        service.resetPassword(new ResetPasswordCommand(rawToken, "FreshStrong123"));

        assertThat(loginFailures.retryAfter("reset@example.com", OTHER_CLIENT, NOW)).isEqualTo(Duration.ZERO);
        assertThat(failureCount("reset@example.com", OTHER_CLIENT)).isZero();
        assertThat(accountFailureCount("reset@example.com")).isEqualTo(5);
        assertThat(service.login(new LoginCommand("reset@example.com", "FreshStrong123", OTHER_CLIENT)).accessToken())
                .isNotBlank();
    }

    /**
     * #311 review B1 through the service: sixteen attempts from different addresses that arrive together
     * when the account wait opens reach the password check once; the others are refused at admission.
     */
    @Test
    void concurrentLoginsFromManyAddressesAreEvaluatedOncePerAccountWait() throws Exception {
        registerVerified("owner@example.com");
        for (int i = 0; i < LoginThrottlePolicy.ACCOUNT_THIRD_CAP; i++) {
            String client = "203.0.113." + (i % 200);
            Duration wait = loginFailures.retryAfter("owner@example.com", client, clock.instant());
            if (!wait.isZero()) {
                clock.advance(wait);
            }
            assertThatThrownBy(() -> service.login(new LoginCommand("owner@example.com", "wrong-password", client)))
                    .isInstanceOf(AuthException.class);
        }
        clock.advance(LoginThrottlePolicy.ACCOUNT_THIRD_DELAY);
        long before = accountFailureCount("owner@example.com");
        int threads = 16;
        java.util.concurrent.ExecutorService pool = java.util.concurrent.Executors.newFixedThreadPool(threads);
        try {
            java.util.concurrent.CountDownLatch start = new java.util.concurrent.CountDownLatch(1);
            java.util.List<java.util.concurrent.Future<Object>> results = new java.util.ArrayList<>();
            for (int i = 0; i < threads; i++) {
                String client = "198.18.4." + i;
                results.add(pool.submit(() -> {
                    start.await();
                    try {
                        service.login(new LoginCommand("owner@example.com", "wrong-password", client));
                    } catch (AuthException expected) {
                        // refused at admission, or evaluated and wrong: both answer like a wrong password
                    }
                    return null;
                }));
            }
            start.countDown();
            for (java.util.concurrent.Future<Object> result : results) {
                result.get(30, java.util.concurrent.TimeUnit.SECONDS);
            }
        } finally {
            pool.shutdownNow();
        }
        assertThat(accountFailureCount("owner@example.com")).isEqualTo(before + 1);
    }

    /** The counters are cleared once the reset has committed, and not when its transaction fails. */
    @Test
    void passwordResetClearsTheCountersOnlyWhenTheTransactionCommits() {
        registerVerified("reset@example.com");
        assertThatThrownBy(() -> service.login(new LoginCommand("reset@example.com", "wrong-password", OTHER_CLIENT)))
                .isInstanceOf(AuthException.class);
        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        ResetPasswordCommand reset =
                new ResetPasswordCommand(passwordResetEmailSender.tokenFor("reset@example.com"), NEW_PASSWORD);

        transactions.failCommits = true;
        assertThatThrownBy(() -> service.resetPassword(reset)).isInstanceOf(IllegalStateException.class);
        assertThat(failureCount("reset@example.com", OTHER_CLIENT)).isEqualTo(1);

        transactions.failCommits = false;
        service.resetPassword(reset);
        assertThat(failureCount("reset@example.com", OTHER_CLIENT)).isZero();
    }

    /** Clearing the counters is best effort: an unavailable throttle store does not fail a reset. */
    @Test
    void passwordResetSucceedsWhenTheThrottleStoreCannotBeCleared() {
        registerVerified("reset@example.com");
        assertThatThrownBy(() -> service.login(new LoginCommand("reset@example.com", "wrong-password", OTHER_CLIENT)))
                .isInstanceOf(AuthException.class);
        throttleStore.failing = true;

        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        service.resetPassword(new ResetPasswordCommand(passwordResetEmailSender.tokenFor("reset@example.com"), "FreshStrong123"));

        throttleStore.failing = false;
        assertThat(failureCount("reset@example.com", OTHER_CLIENT)).isEqualTo(1);
        assertThat(service.login(new LoginCommand("reset@example.com", "FreshStrong123", CLIENT)).accessToken()).isNotBlank();
    }

    /** A request without a client key uses the shared unknown-client pair. */
    @Test
    void missingClientKeyFallsBackToTheSharedUnknownBucket() {
        registerVerified("user@example.com");
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", null)))
                .isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", " ")))
                .isInstanceOf(AuthException.class);

        assertThat(failureCount("user@example.com", LoginFailureTracker.UNKNOWN_CLIENT)).isEqualTo(2);
    }

    @Test
    void loginThrottleDelayExpires() {
        registerVerified("user@example.com");
        for (int i = 0; i < 5; i++) {
            assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", CLIENT)))
                    .isInstanceOf(AuthException.class);
        }

        clock.advance(Duration.ofSeconds(31));

        AuthResult result = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));
        assertThat(result.accessToken()).isNotBlank();
    }

    @Test
    void successfulLoginResetsThisClientsFailureCounter() {
        registerVerified("user@example.com");
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", CLIENT)))
                .isInstanceOf(AuthException.class);
        assertThat(failureCount("user@example.com", CLIENT)).isEqualTo(1);
        assertThat(accountFailureCount("user@example.com")).isEqualTo(1);

        service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));

        assertThat(failureCount("user@example.com", CLIENT)).isZero();
        // v2: the account counter stays (it measures attacks on the account; known clients are exempt from it).
        assertThat(accountFailureCount("user@example.com")).isEqualTo(1);
    }

    @Test
    void registerRejectsWeakPasswordsAndAcceptsStrongPassword() {
        assertThatThrownBy(() -> service.register(new RegisterCommand("weak@example.com", "password123")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.WEAK_PASSWORD);

        RegisterResult result = service.register(new RegisterCommand("strong@example.com", "SaferPass123"));

        assertThat(result.user().email()).isEqualTo("strong@example.com");
    }

    @Test
    void loginBeforeEmailVerificationIsBlockedWithoutIssuingTokens() {
        service.register(new RegisterCommand("pending@example.com", VALID_PASSWORD));

        assertThatThrownBy(() -> service.login(new LoginCommand("pending@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.ACCOUNT_NOT_VERIFIED);
        assertThat(refreshTokens.findByTokenHash("access-anything")).isEmpty();
    }

    @Test
    void verifyEmailActivatesAccountAndSpendsTheToken() {
        service.register(new RegisterCommand("verify@example.com", VALID_PASSWORD));
        String token = emailVerificationSender.tokenFor("verify@example.com");

        AuthUser verified = service.verifyEmail(new VerifyEmailCommand(token));

        assertThat(verified.status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(verified.emailVerified()).isTrue();
        assertThat(verified.emailVerificationTokenHash()).isNull();
        assertThat(verified.emailVerificationExpiresAt()).isNull();
        // CL-F35: a used link must not keep returning the account.
        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(token)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        assertThat(service.login(new LoginCommand("verify@example.com", VALID_PASSWORD, CLIENT)).accessToken()).isNotBlank();
    }

    @Test
    void verifyEmailRejectsInvalidAndExpiredTokens() {
        service.register(new RegisterCommand("expired@example.com", VALID_PASSWORD));
        String token = emailVerificationSender.tokenFor("expired@example.com");

        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand("not-real")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_VERIFICATION_TOKEN);

        clock.advance(Duration.ofHours(25));
        assertThatThrownBy(() -> service.verifyEmail(new VerifyEmailCommand(token)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
    }

    @Test
    void resendVerificationDoesNotIssueTokenWhenAlreadyVerified() {
        service.register(new RegisterCommand("already-verified@example.com", VALID_PASSWORD));
        String first = emailVerificationSender.tokenFor("already-verified@example.com");
        service.verifyEmail(new VerifyEmailCommand(first));
        int sendsBefore = emailVerificationSender.sendCount("already-verified@example.com");

        verificationResendLimiter.allow("already-verified@example.com");
        service.resendVerification(new com.parkio.auth.application.command.ResendVerificationCommand(
                "already-verified@example.com", EmailLocale.EN), Runnable::run);

        assertThat(emailVerificationSender.sendCount("already-verified@example.com")).isEqualTo(sendsBefore);
        assertThat(emailVerificationSender.tokenFor("already-verified@example.com")).isEqualTo(first);
    }

    @Test
    void resendVerificationRotatesTokenAndIsEnumerationSafeWhenLimitedOrUnknown() {
        service.register(new RegisterCommand("resend@example.com", VALID_PASSWORD));
        String first = emailVerificationSender.tokenFor("resend@example.com");
        verificationResendLimiter.allow("resend@example.com");

        service.resendVerification(new com.parkio.auth.application.command.ResendVerificationCommand(
                "resend@example.com"), Runnable::run);
        String second = emailVerificationSender.tokenFor("resend@example.com");

        assertThat(second).isNotEqualTo(first);
        int sendsAfterRotate = emailVerificationSender.sendCount("resend@example.com");
        verificationResendLimiter.deny("resend@example.com");
        service.resendVerification(new com.parkio.auth.application.command.ResendVerificationCommand(
                "resend@example.com"), Runnable::run);
        assertThat(emailVerificationSender.tokenFor("resend@example.com")).isEqualTo(second);
        assertThat(emailVerificationSender.sendCount("resend@example.com")).isEqualTo(sendsAfterRotate);

        service.resendVerification(new com.parkio.auth.application.command.ResendVerificationCommand(
                "unknown@example.com"), Runnable::run);
        // No exception and no observable unknown-email signal.
    }

    @Test
    void resendVerificationSendsNothingForAnAccountBeingErasedOrErased() {
        service.register(new RegisterCommand("leaving@example.com", VALID_PASSWORD));
        int sendsAtRegistration = emailVerificationSender.sendCount("leaving@example.com");
        AuthUser user = authUsers.findByEmail("leaving@example.com").orElseThrow();
        user.beginErasure(clock.instant());
        authUsers.save(user);

        service.resendVerification(new com.parkio.auth.application.command.ResendVerificationCommand(
                "leaving@example.com"), Runnable::run);

        assertThat(emailVerificationSender.sendCount("leaving@example.com")).isEqualTo(sendsAtRegistration);
        assertThat(user.emailVerificationTokenHash()).isNull();

        // Erasure clears emailVerified, so the tombstone row looks unverified.
        String tombstone = "erased-" + user.id() + "@invalid.localhost";
        user.finishErasure(tombstone, "replacement-hash", clock.instant());
        authUsers.save(user);

        service.resendVerification(
                new com.parkio.auth.application.command.ResendVerificationCommand(tombstone), Runnable::run);

        assertThat(emailVerificationSender.sendCount(tombstone)).isZero();
        assertThat(user.emailVerificationTokenHash()).isNull();
    }

    @Test
    void registerPersistsPreferredLocaleAndResendIgnoresRequestLocaleOverride() {
        RegisterResult result = service.register(new RegisterCommand(
                "locale@example.com", VALID_PASSWORD, EmailLocale.EN));
        assertThat(result.user().preferredLocale()).isEqualTo(EmailLocale.EN);
        assertThat(emailVerificationSender.localeFor("locale@example.com")).isEqualTo(EmailLocale.EN);

        AuthUser stored = authUsers.findByEmail("locale@example.com").orElseThrow();
        assertThat(stored.preferredLocale()).isEqualTo(EmailLocale.EN);

        verificationResendLimiter.allow("locale@example.com");
        // Client asks for TR, but registration locale EN must be preserved for resend.
        service.resendVerification(new com.parkio.auth.application.command.ResendVerificationCommand(
                "locale@example.com", EmailLocale.TR), Runnable::run);
        assertThat(emailVerificationSender.localeFor("locale@example.com")).isEqualTo(EmailLocale.EN);
    }

    /** The reset link goes to the account's owner, so it is in the account's language, as the resend is. */
    @Test
    void resetLinkIsWrittenInTheAccountsLanguageNotThePages() {
        service.register(new RegisterCommand("reset-locale@example.com", VALID_PASSWORD, EmailLocale.EN));
        service.verifyEmail(new VerifyEmailCommand(emailVerificationSender.tokenFor("reset-locale@example.com")));

        service.forgotPassword(new ForgotPasswordCommand("reset-locale@example.com", EmailLocale.TR), Runnable::run);

        assertThat(passwordResetEmailSender.localeFor("reset-locale@example.com")).isEqualTo(EmailLocale.EN);
    }

    @Test
    void forgotPasswordIsEnumerationSafeAndStoresOnlyResetTokenHash() {
        registerVerified("reset@example.com");

        service.forgotPassword(new ForgotPasswordCommand("RESET@example.com"), Runnable::run);
        service.forgotPassword(new ForgotPasswordCommand("unknown@example.com"), Runnable::run);

        String rawToken = passwordResetEmailSender.tokenFor("reset@example.com");
        assertThat(rawToken).isNotBlank();
        assertThat(passwordResetTokens.findByTokenHash(rawToken)).isEmpty();
        assertThat(passwordResetTokens.findByTokenHash(refreshTokenHasher.hash(rawToken)))
                .hasValueSatisfying(token -> assertThat(token.expiresAt()).isEqualTo(NOW.plus(Duration.ofHours(1))));
        assertThat(passwordResetEmailSender.sentEmails()).containsExactly("reset@example.com");
    }

    @Test
    void forgotPasswordInvalidatesPreviousActiveResetTokens() {
        registerVerified("reset@example.com");
        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        String first = passwordResetEmailSender.tokenFor("reset@example.com");
        clock.advance(Duration.ofMinutes(6));

        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);

        PasswordResetToken firstToken = passwordResetTokens.findByTokenHash(refreshTokenHasher.hash(first))
                .orElseThrow();
        assertThat(firstToken.consumedAt()).isEqualTo(NOW.plus(Duration.ofMinutes(6)));
    }

    @Test
    void pendingVerificationAccountReceivesAPasswordResetLink() {
        service.register(new RegisterCommand("pending-reset@example.com", VALID_PASSWORD));

        service.forgotPassword(new ForgotPasswordCommand("pending-reset@example.com"), Runnable::run);

        // D-D3 (AUTHAPI-07): an unverified account is no longer a dead end for "forgot password".
        assertThat(passwordResetEmailSender.sentEmails()).containsExactly("pending-reset@example.com");
    }

    /** A mail the provider refused went nowhere: the cooldown is given back, or the next request would be dropped. */
    @Test
    void refusedResetDeliveryGivesTheCooldownBackAndStoresNoToken() {
        registerVerified("reset@example.com");
        passwordResetEmailSender.failure = EmailDeliveryException.refused("provider 503 (provider_5xx)");

        assertThatThrownBy(() -> service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run))
                .isSameAs(passwordResetEmailSender.failure);

        assertThat(passwordResetLimiter.released).containsExactly("reset@example.com");
        assertThat(passwordResetTokens.byHash).isEmpty();
    }

    @Test
    void refusedVerificationResendGivesTheCooldownBackAndKeepsTheEarlierLink() {
        service.register(new RegisterCommand("resend@example.com", VALID_PASSWORD));
        String first = emailVerificationSender.tokenFor("resend@example.com");
        emailVerificationSender.failure = EmailDeliveryException.refused("provider 429 (rate_limited)");

        assertThatThrownBy(() -> service.resendVerification(
                new com.parkio.auth.application.command.ResendVerificationCommand("resend@example.com"), Runnable::run))
                .isSameAs(emailVerificationSender.failure);

        assertThat(verificationResendLimiter.released).containsExactly("resend@example.com");
        assertThat(service.verifyEmail(new VerifyEmailCommand(first)).emailVerified()).isTrue();
    }

    /** After a time-out or a broken connection the provider may still have sent the mail, so the cooldown stays. */
    @Test
    void resetDeliveryThatMayHaveGoneOutKeepsTheCooldown() {
        registerVerified("reset@example.com");
        passwordResetEmailSender.failure = new EmailDeliveryException(
                "Resend transactional email delivery failed", new SocketTimeoutException("Read timed out"));

        assertThatThrownBy(() -> service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run))
                .isSameAs(passwordResetEmailSender.failure);

        assertThat(passwordResetLimiter.released).isEmpty();
        assertThat(passwordResetTokens.byHash).isEmpty();
    }

    @Test
    void verificationResendThatMayHaveGoneOutKeepsTheCooldown() {
        service.register(new RegisterCommand("resend@example.com", VALID_PASSWORD));
        emailVerificationSender.failure = new EmailDeliveryException(
                "Resend transactional email delivery failed", new SocketTimeoutException("Read timed out"));

        assertThatThrownBy(() -> service.resendVerification(
                new com.parkio.auth.application.command.ResendVerificationCommand("resend@example.com"), Runnable::run))
                .isSameAs(emailVerificationSender.failure);

        assertThat(verificationResendLimiter.released).isEmpty();
    }

    /** Anything that is not the provider's own refusal is treated the same way, whatever raised it. */
    @Test
    void anUnexplainedFailureOfAResetRequestKeepsTheCooldown() {
        registerVerified("reset@example.com");
        passwordResetEmailSender.failure = new IllegalStateException("connection pool exhausted");

        assertThatThrownBy(() -> service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run))
                .isSameAs(passwordResetEmailSender.failure);

        assertThat(passwordResetLimiter.released).isEmpty();
    }

    /**
     * The cooldown is asked before anything about the account, so while its store is away or refuses writes the
     * refusal is the same with an account and without one, and nothing is left to run afterwards.
     */
    @Test
    void withoutTheCooldownStoreEveryAddressIsRefusedAndNothingIsSent() {
        registerVerified("known@example.com");
        service.register(new RegisterCommand("pending@example.com", VALID_PASSWORD));
        passwordResetLimiter.failure = new IllegalStateException("store away");
        verificationResendLimiter.failure = new IllegalStateException("store away");
        List<Runnable> afterwards = new ArrayList<>();

        for (String email : List.of("known@example.com", "pending@example.com", "unknown@example.com")) {
            assertThatThrownBy(() -> service.forgotPassword(new ForgotPasswordCommand(email), afterwards::add))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.EMAIL_DELIVERY_UNAVAILABLE);
            assertThatThrownBy(() -> service.resendVerification(
                    new com.parkio.auth.application.command.ResendVerificationCommand(email), afterwards::add))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.EMAIL_DELIVERY_UNAVAILABLE);
        }

        assertThat(afterwards).isEmpty();
        assertThat(passwordResetEmailSender.sentEmails()).isEmpty();
        assertThat(emailVerificationSender.sendCount("pending@example.com")).isEqualTo(1);
    }

    /** Nothing goes out above the mail limits: the link the person has stays valid and the next request is not dropped. */
    @Test
    void aWithheldLinkKeepsTheEarlierOneAndGivesTheWaitingTimeBack() {
        registerVerified("reset@example.com");
        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        String resetLink = passwordResetEmailSender.tokenFor("reset@example.com");
        service.register(new RegisterCommand("pending@example.com", VALID_PASSWORD));
        String verificationLink = emailVerificationSender.tokenFor("pending@example.com");
        mailBudget.spent = true;

        assertThatThrownBy(() -> service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run))
                .isInstanceOf(MailBudgetSpentException.class);
        assertThatThrownBy(() -> service.resendVerification(
                new ResendVerificationCommand("pending@example.com"), Runnable::run))
                .isInstanceOf(MailBudgetSpentException.class);

        assertThat(passwordResetEmailSender.tokenFor("reset@example.com")).isEqualTo(resetLink);
        assertThat(emailVerificationSender.sendCount("pending@example.com")).isEqualTo(1);
        assertThat(passwordResetLimiter.released).containsExactly("reset@example.com");
        assertThat(verificationResendLimiter.released).containsExactly("pending@example.com");
        service.checkResetToken(resetLink);
        assertThat(service.verifyEmail(new VerifyEmailCommand(verificationLink)).emailVerified()).isTrue();
    }

    /** An admin may know about the account, so they hear that nothing went out and how long to wait. */
    @Test
    void anAdminHearsThatTheMailLimitIsReached() {
        service.register(new RegisterCommand("support@example.com", VALID_PASSWORD));
        mailBudget.spent = true;

        assertThatThrownBy(() -> service.resendVerificationForUser(
                authUsers.findByEmail("support@example.com").orElseThrow()))
                .isInstanceOfSatisfying(RateLimitedException.class, refused -> {
                    assertThat(refused.errorCode()).isEqualTo(AuthErrorCode.RATE_LIMITED);
                    assertThat(refused.retryAfter()).isEqualTo(FakeMailBudget.WAIT);
                });

        assertThat(verificationResendLimiter.released).containsExactly("support@example.com");
    }

    @Test
    void aRegistrationAboveTheMailLimitsIsStoredAndTheNextOneMailsItsLink() {
        registrationMailLimiter.oneMailAnHour = true;
        mailBudget.spent = true;

        RegisterResult result = service.register(new RegisterCommand("later@example.com", VALID_PASSWORD));

        assertThat(result.user().status()).isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
        assertThat(emailVerificationSender.sendCount("later@example.com")).isZero();
        mailBudget.spent = false;
        service.register(new RegisterCommand("later@example.com", VALID_PASSWORD));
        assertThat(service.verifyEmail(new VerifyEmailCommand(
                emailVerificationSender.tokenFor("later@example.com"))).emailVerified()).isTrue();
    }

    @Test
    void aRepeatedRegistrationAboveTheMailLimitsKeepsTheEarlierLink() {
        service.register(new RegisterCommand("again-spent@example.com", VALID_PASSWORD));
        String link = emailVerificationSender.tokenFor("again-spent@example.com");
        mailBudget.spent = true;

        service.register(new RegisterCommand("again-spent@example.com", VALID_PASSWORD));

        assertThat(emailVerificationSender.sendCount("again-spent@example.com")).isEqualTo(1);
        assertThat(service.verifyEmail(new VerifyEmailCommand(link)).emailVerified()).isTrue();
    }

    /** The limits keep a place of the address for a mail with a link and hold back no link that is the only one. */
    @Test
    void aRegistrationTellsTheLimitsWhatItsMailIs() {
        service.register(new RegisterCommand("kinds@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("kinds@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("kinds@example.com", NEW_PASSWORD));
        service.register(new RegisterCommand("kinds@example.com", THIRD_PASSWORD));
        registerVerified("known@example.com");
        service.register(new RegisterCommand("known@example.com", NEW_PASSWORD));

        assertThat(mailBudget.asked).containsExactly(
                MailBudget.Mail.LINK, MailBudget.Mail.LINK,
                MailBudget.Mail.ONLY_LINK,  // another password ended the links before
                MailBudget.Mail.LINK,
                MailBudget.Mail.LINK, MailBudget.Mail.NOTICE);
    }

    /** The hour's last mails are kept for whoever has a verified address, so the limits have to hear who asks. */
    @Test
    void theLimitsHearWhoAsksForAMail() {
        service.register(new RegisterCommand("pending@example.com", VALID_PASSWORD));
        service.resendVerification(new ResendVerificationCommand("pending@example.com"), Runnable::run);
        service.forgotPassword(new ForgotPasswordCommand("pending@example.com"), Runnable::run);
        service.resendVerificationForUser(authUsers.findByEmail("pending@example.com").orElseThrow());
        service.register(new RegisterCommand("pending@example.com", NEW_PASSWORD));
        // Another password has left the account without one, so asking again brings a reset link from here on.
        service.resendVerification(new ResendVerificationCommand("pending@example.com"), Runnable::run);
        service.resendVerificationForUser(authUsers.findByEmail("pending@example.com").orElseThrow());
        assertThat(mailBudget.askers).containsExactly(
                MailBudget.Asker.REGISTRATION, MailBudget.Asker.UNVERIFIED, MailBudget.Asker.UNVERIFIED,
                MailBudget.Asker.ADMIN,
                MailBudget.Asker.REGISTRATION, MailBudget.Asker.UNVERIFIED, MailBudget.Asker.ADMIN);

        registerVerified("owner@example.com");
        mailBudget.askers.clear();
        service.register(new RegisterCommand("owner@example.com", NEW_PASSWORD));
        service.forgotPassword(new ForgotPasswordCommand("owner@example.com"), Runnable::run);
        assertThat(mailBudget.askers).as("somebody else's registration is nobody's reset")
                .containsExactly(MailBudget.Asker.REGISTRATION, MailBudget.Asker.VERIFIED);
    }

    /** Somebody else may have used up the mails of the address, so its limit holds back only what would be a second link. */
    @Test
    void theAddressLimitHoldsBackNoResetWhileNoLinkWorks() {
        registerVerified("owner@example.com");
        mailBudget.spentForTheAddress = true;

        service.forgotPassword(new ForgotPasswordCommand("owner@example.com"), Runnable::run);
        String link = passwordResetEmailSender.tokenFor("owner@example.com");

        assertThatThrownBy(() -> service.forgotPassword(new ForgotPasswordCommand("owner@example.com"), Runnable::run))
                .isInstanceOf(MailBudgetSpentException.class);
        service.resetPassword(new ResetPasswordCommand(link, NEW_PASSWORD));
    }

    /** Inside the cooldown of registrations another password ends the links without a mail. */
    @Test
    void whoLostTheLinksWithoutAMailGetsOneAboveTheAddressLimit() {
        service.register(new RegisterCommand("lost@example.com", VALID_PASSWORD));
        registrationMailLimiter.blocked.add("lost@example.com");
        mailBudget.spentForTheAddress = true;
        service.register(new RegisterCommand("lost@example.com", NEW_PASSWORD));
        assertThat(passwordResetEmailSender.finishTokenFor("lost@example.com")).isNull();

        service.resendVerification(new ResendVerificationCommand("lost@example.com"), Runnable::run);

        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.finishTokenFor("lost@example.com"), THIRD_PASSWORD));
        assertThat(authUsers.findByEmail("lost@example.com").orElseThrow().emailVerified()).isTrue();
    }

    /** Nobody has the link of a mail that failed, so it must not count as the one that works and hold back the next. */
    @Test
    void aClearingWhoseMailFailedHoldsBackNoReset() {
        for (RuntimeException failure : List.of(EmailDeliveryException.refused("provider 429 (rate_limited)"),
                new EmailDeliveryException("Resend transactional email delivery failed",
                        new SocketTimeoutException("Read timed out")))) {
            String email = "lost" + mailBudget.asked.size() + "@example.com";
            service.register(new RegisterCommand(email, VALID_PASSWORD));
            passwordResetEmailSender.failure = failure;
            service.register(new RegisterCommand(email, NEW_PASSWORD));
            passwordResetEmailSender.failure = null;
            mailBudget.spentForTheAddress = true;

            service.forgotPassword(new ForgotPasswordCommand(email), Runnable::run);

            service.resetPassword(new ResetPasswordCommand(passwordResetEmailSender.tokenFor(email), THIRD_PASSWORD));
            assertThat(authUsers.findByEmail(email).orElseThrow().emailVerified()).isTrue();
            mailBudget.spentForTheAddress = false;
        }
    }

    /** Only the link of the failed mail ends; the one that arrived before keeps working. */
    @Test
    void aFailedMailOfARepeatedRegistrationKeepsTheEarlierLink() {
        service.register(new RegisterCommand("twice@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("twice@example.com", NEW_PASSWORD));
        String delivered = passwordResetEmailSender.finishTokenFor("twice@example.com");
        passwordResetEmailSender.failure = EmailDeliveryException.refused("provider 503 (provider_5xx)");
        service.register(new RegisterCommand("twice@example.com", THIRD_PASSWORD));

        service.resetPassword(new ResetPasswordCommand(delivered, NEW_PASSWORD));

        assertThat(authUsers.findByEmail("twice@example.com").orElseThrow().emailVerified()).isTrue();
    }

    /** The registration is stored by then, and with a full mail queue its own request ends the link. */
    @Test
    void aLinkThatCannotBeEndedDoesNotFailTheRegistration() {
        service.register(new RegisterCommand("stored@example.com", VALID_PASSWORD));
        passwordResetEmailSender.failure = EmailDeliveryException.refused("provider 503 (provider_5xx)");
        passwordResetTokens.failure = new IllegalStateException("database away");

        RegisterResult result = service.register(new RegisterCommand("stored@example.com", NEW_PASSWORD));

        assertThat(result.user().status()).isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
    }

    /** No further mail can bring another link until then: whoever knows the address may have used them up. */
    @Test
    void theLinkOfTheLastMailForNowWorksUntilTheNextOneCanGoOut() {
        registerVerified("reset@example.com");
        service.register(new RegisterCommand("finish@example.com", VALID_PASSWORD));
        mailBudget.untilNextMail = Duration.ofHours(17);

        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        assertResetLinkLives(passwordResetEmailSender.tokenFor("reset@example.com"), Duration.ofHours(17));
        for (String anotherPassword : List.of(NEW_PASSWORD, THIRD_PASSWORD)) {
            service.register(new RegisterCommand("finish@example.com", anotherPassword));
            assertResetLinkLives(passwordResetEmailSender.finishTokenFor("finish@example.com"), Duration.ofHours(17));
        }

        assertThat(passwordResetEmailSender.namedLives).containsOnly(
                Map.entry("reset@example.com", Duration.ofHours(17)),
                Map.entry("finish@example.com", Duration.ofHours(17)));
    }

    @Test
    void aLinkNeverLivesShorterThanUsual() {
        registerVerified("reset@example.com");
        mailBudget.untilNextMail = Duration.ofMinutes(59);

        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);

        assertResetLinkLives(passwordResetEmailSender.tokenFor("reset@example.com"), Duration.ofHours(1));
        assertThat(passwordResetEmailSender.namedLives).isEmpty();
    }

    private void assertResetLinkLives(String rawToken, Duration life) {
        assertThat(passwordResetTokens.findByTokenHash(refreshTokenHasher.hash(rawToken)).orElseThrow().expiresAt())
                .isEqualTo(NOW.plus(life));
    }

    /** Only the provider's own refusal proves that a mail did not go out; anything else stays counted. */
    @Test
    void aMailCountsUnlessTheProviderRefusedIt() {
        registerVerified("reset@example.com");
        service.register(new RegisterCommand("pending@example.com", VALID_PASSWORD));
        mailBudget.counted.clear();
        RuntimeException refused = EmailDeliveryException.refused("provider 429 (rate_limited)");
        RuntimeException unclear = new EmailDeliveryException(
                "Resend transactional email delivery failed", new SocketTimeoutException("Read timed out"));

        for (RuntimeException failure : List.of(refused, unclear)) {
            passwordResetEmailSender.failure = failure;
            emailVerificationSender.failure = failure;
            assertThatThrownBy(() -> service.forgotPassword(
                    new ForgotPasswordCommand("reset@example.com"), Runnable::run)).isSameAs(failure);
            assertThatThrownBy(() -> service.resendVerification(
                    new ResendVerificationCommand("pending@example.com"), Runnable::run)).isSameAs(failure);
            service.register(new RegisterCommand("new@example.com", VALID_PASSWORD));

            assertThat(mailBudget.counted).containsExactlyElementsOf(failure == refused
                    ? List.of() : List.of("reset@example.com", "pending@example.com", "new@example.com"));
        }
    }

    /** The cooldown and the limits share one store, so one failed call says enough and the mail goes out. */
    @Test
    void aRegistrationWithoutTheCooldownStoreMailsWithoutAskingTheLimits() {
        registrationMailLimiter.failure = new IllegalStateException("store away");
        mailBudget.spent = true;

        service.register(new RegisterCommand("no-store@example.com", VALID_PASSWORD));

        assertThat(emailVerificationSender.sendCount("no-store@example.com")).isEqualTo(1);
    }

    @Test
    void aClientThatRegistersTooOftenIsRefusedBeforeTheAddressIsLookedAt() {
        service.register(new RegisterCommand("known@example.com", VALID_PASSWORD));
        int comparisons = passwordHasher.comparisons();
        registrationClientWait = Optional.of(Duration.ofMinutes(20));

        for (String email : List.of("known@example.com", "new@example.com")) {
            assertThatThrownBy(() -> service.register(
                    new RegisterCommand(email, VALID_PASSWORD, EmailLocale.TR, null, null, CLIENT)))
                    .isInstanceOfSatisfying(RateLimitedException.class,
                            refused -> assertThat(refused.retryAfter()).isEqualTo(Duration.ofMinutes(20)));
        }

        assertThat(registrationClients).endsWith(CLIENT, CLIENT);
        assertThat(passwordHasher.comparisons()).isEqualTo(comparisons);
        assertThat(authUsers.findByEmail("new@example.com")).isEmpty();
        assertThat(registrationMailLimiter.asked).containsOnlyKeys("known@example.com");
    }

    /** What is refused before any work, such as a password that is too short, is no registration of the client yet. */
    @Test
    void aRegistrationThatIsRefusedAtOnceDoesNotCountForTheClient() {
        service = buildService(RegistrationMode.INVITE, false);

        assertThatThrownBy(() -> service.register(
                new RegisterCommand("typo@example.com", "short", EmailLocale.TR, "any-invite")))
                .isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.register(new RegisterCommand("uninvited@example.com", VALID_PASSWORD)))
                .isInstanceOf(AuthException.class);

        assertThat(registrationClients).isEmpty();
    }

    /** The account commits before its e-mail goes out, so a failed delivery leaves it to be verified later. */
    @Test
    void registrationSurvivesAFailedVerificationEmail() {
        emailVerificationSender.failure = new IllegalStateException("provider down");

        RegisterResult result = service.register(new RegisterCommand("late-mail@example.com", VALID_PASSWORD));

        assertThat(result.user().status()).isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
        assertThat(outbox.events).hasSize(1);
        emailVerificationSender.failure = null;
        service.resendVerification(
                new com.parkio.auth.application.command.ResendVerificationCommand("late-mail@example.com"), Runnable::run);
        String resent = emailVerificationSender.tokenFor("late-mail@example.com");
        assertThat(service.verifyEmail(new VerifyEmailCommand(resent)).emailVerified()).isTrue();
    }

    /** AU-7: nothing went out, so the address gets its hour back and the next registration mails a link. */
    @Test
    void aRefusedRegistrationMailGivesTheAddressItsHourBack() {
        registrationMailLimiter.oneMailAnHour = true;
        emailVerificationSender.failure = EmailDeliveryException.refused("provider 429 (rate_limited)");
        service.register(new RegisterCommand("refused-mail@example.com", VALID_PASSWORD));
        emailVerificationSender.failure = null;

        service.register(new RegisterCommand("refused-mail@example.com", VALID_PASSWORD));

        assertThat(emailVerificationSender.sendCount("refused-mail@example.com")).isEqualTo(1);
        assertThat(service.verifyEmail(new VerifyEmailCommand(
                emailVerificationSender.tokenFor("refused-mail@example.com"))).emailVerified()).isTrue();
    }

    /** After a time-out the mail may be in the mailbox, so the hour goes on, as for a reset. */
    @Test
    void aRegistrationMailThatMayHaveGoneOutKeepsTheHour() {
        registrationMailLimiter.oneMailAnHour = true;
        emailVerificationSender.failure = new EmailDeliveryException(
                "Resend transactional email delivery failed", new SocketTimeoutException("Read timed out"));
        service.register(new RegisterCommand("unclear-mail@example.com", VALID_PASSWORD));
        emailVerificationSender.failure = null;

        service.register(new RegisterCommand("unclear-mail@example.com", VALID_PASSWORD));

        assertThat(emailVerificationSender.sendCount("unclear-mail@example.com")).isZero();
    }

    @Test
    void resetPasswordEnforcesPolicyConsumesTokenRevokesRefreshAndBumpsEpoch() {
        AuthResult session = registerVerifiedAndLogin("reset@example.com");
        UUID userId = session.user().id();
        long before = service.sessionEpoch(userId);
        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("reset@example.com");

        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, "password123")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.WEAK_PASSWORD);

        service.resetPassword(new ResetPasswordCommand(rawToken, "FreshStrong123"));

        AuthUser user = authUsers.findById(userId).orElseThrow();
        RefreshToken refresh = refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken()))
                .orElseThrow();
        PasswordResetToken token = passwordResetTokens.findByTokenHash(refreshTokenHasher.hash(rawToken))
                .orElseThrow();
        assertThat(passwordHasher.matches("FreshStrong123", user.passwordHash())).isTrue();
        assertThat(refresh.isRevoked()).isTrue();
        assertThat(refresh.revokedReason()).isEqualTo(RefreshTokenRevocationReason.PASSWORD_CHANGED);
        assertThat(token.consumedAt()).isEqualTo(NOW);
        assertThat(service.sessionEpoch(userId)).isEqualTo(before + 1);
    }

    /** D-D3: an unverified account gets a reset link, and completing the reset verifies the address. */
    @Test
    void aResetOfAnUnverifiedAccountVerifiesItsAddress() {
        RegisterResult registered = service.register(new RegisterCommand("unverified@example.com", VALID_PASSWORD));

        service.forgotPassword(new ForgotPasswordCommand("unverified@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("unverified@example.com");
        service.checkResetToken(rawToken);
        service.resetPassword(new ResetPasswordCommand(rawToken, NEW_PASSWORD));

        AuthUser user = authUsers.findById(registered.user().id()).orElseThrow();
        assertThat(user.emailVerified()).isTrue();
        assertThat(user.status()).isEqualTo(AuthUserStatus.ACTIVE);
        assertThat(service.login(new LoginCommand("unverified@example.com", NEW_PASSWORD, CLIENT))).isNotNull();
    }

    /** D-D3 with D-D4: the reset of an invited, unverified account spends its invite like the link would. */
    @Test
    void aResetOfAnInvitedUnverifiedAccountSpendsItsInvite() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-reset");
        service.register(new RegisterCommand("invited@example.com", VALID_PASSWORD, EmailLocale.TR, "invite-reset"));

        service.forgotPassword(new ForgotPasswordCommand("invited@example.com"), Runnable::run);
        service.resetPassword(new ResetPasswordCommand(
                passwordResetEmailSender.tokenFor("invited@example.com"), NEW_PASSWORD));

        assertThat(authUsers.findByEmail("invited@example.com").orElseThrow().emailVerified()).isTrue();
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-reset"))).isTrue();
    }

    /** E2E-WA-22: the current password is refused as the new one, and the link stays usable. */
    @Test
    void aResetToTheCurrentPasswordIsRefusedAndKeepsTheLink() {
        registerVerified("same@example.com");
        service.forgotPassword(new ForgotPasswordCommand("same@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("same@example.com");

        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, VALID_PASSWORD)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.PASSWORD_UNCHANGED);

        service.checkResetToken(rawToken);
        service.resetPassword(new ResetPasswordCommand(rawToken, NEW_PASSWORD));
    }

    /** D-P22 (S1): three "choose a different password" answers per link; the third uses the link up. */
    @Test
    void aResetLinkAnswersPasswordUnchangedAtMostThreeTimes() {
        registerVerified("probe@example.com");
        service.forgotPassword(new ForgotPasswordCommand("probe@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("probe@example.com");

        for (int answer = 1; answer <= 3; answer++) {
            assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, VALID_PASSWORD)))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.PASSWORD_UNCHANGED);
        }

        // The link is used up: it answers as any dead link does, to a guess, a new password and the C12 check.
        for (String password : new String[] {VALID_PASSWORD, NEW_PASSWORD}) {
            assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, password)))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
        }
        assertThatThrownBy(() -> service.checkResetToken(rawToken))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
        assertThat(service.login(new LoginCommand("probe@example.com", VALID_PASSWORD, CLIENT)).accessToken())
                .isNotBlank();
    }

    /** D-P22 (S1): answers below the limit leave a successful reset unaffected. */
    @Test
    void aResetAfterTwoUnchangedAnswersStillSucceeds() {
        registerVerified("second-try@example.com");
        service.forgotPassword(new ForgotPasswordCommand("second-try@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("second-try@example.com");
        for (int answer = 1; answer <= 2; answer++) {
            assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, VALID_PASSWORD)))
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.PASSWORD_UNCHANGED);
        }

        service.resetPassword(new ResetPasswordCommand(rawToken, NEW_PASSWORD));

        assertThat(service.login(new LoginCommand("second-try@example.com", NEW_PASSWORD, CLIENT)).accessToken())
                .isNotBlank();
    }

    @Test
    void theUnchangedAnswerLimitIsAtLeastOne() {
        assertThatThrownBy(() -> service.configureResetLinks(0)).isInstanceOf(IllegalArgumentException.class);
        service.configureResetLinks(1);
        registerVerified("once@example.com");
        service.forgotPassword(new ForgotPasswordCommand("once@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("once@example.com");

        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, VALID_PASSWORD)))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.PASSWORD_UNCHANGED);
        assertThatThrownBy(() -> service.checkResetToken(rawToken))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
    }

    /**
     * AU-4 with D-A1: an appeal needs the password, so a suspended owner who forgot it chooses a new one. That
     * lifts nothing: the account stays suspended, sign-in is refused as before, and only the appeal opens.
     */
    @Test
    void aSuspendedOwnerWhoForgotThePasswordChoosesANewOneForTheAppeal() {
        registerVerified("suspended@example.com");
        UUID userId = authUsers.findByEmail("suspended@example.com").orElseThrow().id();
        service.handleUserSuspended(suspendedEvent(userId, NOW));

        service.forgotPassword(new ForgotPasswordCommand("suspended@example.com"), Runnable::run);
        String link = passwordResetEmailSender.tokenFor("suspended@example.com");
        assertThat(link).isNotNull();
        service.checkResetToken(link);
        service.resetPassword(new ResetPasswordCommand(link, NEW_PASSWORD));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        LoginCommand signIn = new LoginCommand("suspended@example.com", NEW_PASSWORD, CLIENT);
        assertThatThrownBy(() -> service.login(signIn))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.USER_NOT_ACTIVE);
        assertThat(service.appealSession(signIn).accessToken()).isEqualTo("appeal-" + userId);
    }

    /** A banned account, one being deleted and a deleted one get no reset; nor does an older link work for them. */
    @Test
    void aBannedOrDeletedAccountGetsNoReset() {
        for (AuthUserStatus closed : List.of(
                AuthUserStatus.BANNED, AuthUserStatus.ERASURE_IN_PROGRESS, AuthUserStatus.ERASED)) {
            String email = "closed-" + closed.ordinal() + "@example.com";
            assertGetsNoReset(new AuthUser(UUID.randomUUID(), email, passwordHasher.hash(VALID_PASSWORD), closed, null,
                    Set.of(USER_ROLE), NOW, 0L));
        }
    }

    /** Its address was never proven, and an appeal session is refused to it, so a new password opens nothing. */
    @Test
    void aSuspendedAccountThatNeverVerifiedGetsNoReset() {
        service.register(new RegisterCommand("never-verified@example.com", VALID_PASSWORD));
        AuthUser user = authUsers.findByEmail("never-verified@example.com").orElseThrow();
        user.suspend(NOW, CASE_A);

        assertGetsNoReset(user);
    }

    private void assertGetsNoReset(AuthUser user) {
        authUsers.save(user);
        String earlierLink = "earlier-link-" + user.email();
        passwordResetTokens.save(PasswordResetToken.issue(
                user.id(), refreshTokenHasher.hash(earlierLink), NOW.plus(Duration.ofHours(1)), NOW));

        service.forgotPassword(new ForgotPasswordCommand(user.email()), Runnable::run);

        assertThat(passwordResetEmailSender.sentEmails()).as("%s", user.status()).isEmpty();
        assertThatThrownBy(() -> service.checkResetToken(earlierLink))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(earlierLink, NEW_PASSWORD)))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
    }

    /**
     * C21 (S2): an unverified account whose invite a later registration took cannot complete a reset, so its link
     * fails the C12 check as the reset would, and it gets no new reset mail.
     */
    @Test
    void anAccountWhoseInviteMovedGetsNoResetAndItsLinkFailsTheCheck() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-moved");
        service.register(new RegisterCommand("first-holder@example.com", VALID_PASSWORD, EmailLocale.TR,
                "invite-moved"));
        service.forgotPassword(new ForgotPasswordCommand("first-holder@example.com"), Runnable::run);
        String earlierLink = passwordResetEmailSender.tokenFor("first-holder@example.com");
        service.checkResetToken(earlierLink);

        service.register(new RegisterCommand("second-holder@example.com", VALID_PASSWORD, EmailLocale.TR,
                "invite-moved"));

        assertThatThrownBy(() -> service.checkResetToken(earlierLink))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(earlierLink, NEW_PASSWORD)))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
        service.forgotPassword(new ForgotPasswordCommand("first-holder@example.com"), Runnable::run);
        assertThat(passwordResetEmailSender.tokenFor("first-holder@example.com")).isEqualTo(earlierLink);
    }

    /**
     * S3: an invite reserved for an account that verified without spending it (under an older image, after a
     * rollback) was used: the next registration with it is refused, and the invite is spent for good.
     */
    @Test
    void anInviteHeldByAnAccountThatVerifiedUnderAnOlderImageAdmitsNoOneElse() {
        service = buildService(RegistrationMode.INVITE, false);
        seedInvite("invite-rolled-back");
        service.register(new RegisterCommand("old-image@example.com", VALID_PASSWORD, EmailLocale.TR,
                "invite-rolled-back"));
        AuthUser verifiedByOldImage = authUsers.findByEmail("old-image@example.com").orElseThrow();
        verifiedByOldImage.verifyEmail(clock.instant());
        authUsers.save(verifiedByOldImage);

        for (String email : new String[] {"newcomer-a@example.com", "newcomer-b@example.com"}) {
            assertThatThrownBy(() -> service.register(
                    new RegisterCommand(email, VALID_PASSWORD, EmailLocale.TR, "invite-rolled-back")))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.REGISTRATION_INVITE_INVALID);
            assertThat(authUsers.findByEmail(email)).isEmpty();
        }
        assertThat(registrationInvites.spent(refreshTokenHasher.hash("invite-rolled-back"))).isTrue();
    }

    /** S5: every registration path hands its mail to the dispatch executor; none calls the provider itself. */
    @Test
    void everyRegistrationPathHandsItsMailToTheDispatchExecutor() {
        registerVerified("dispatch-known@example.com");
        List<Runnable> handedOver = new ArrayList<>();
        service.useRegistrationMailDispatch(handedOver::add);

        service.register(new RegisterCommand("dispatch-new@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("dispatch-known@example.com", VALID_PASSWORD));

        assertThat(handedOver).hasSize(2);
        assertThat(emailVerificationSender.sendCount("dispatch-new@example.com")).isZero();
        assertThat(noticeSender.sent).isEmpty();
        handedOver.forEach(Runnable::run);
        assertThat(emailVerificationSender.sendCount("dispatch-new@example.com")).isEqualTo(1);
        assertThat(emailVerificationSender.sendCount("dispatch-known@example.com")).isEqualTo(1);
        assertThat(noticeSender.sent).containsExactly("dispatch-known@example.com");
    }

    /** C12: the check answers like the reset would, without using the link. */
    @Test
    void theResetLinkCheckAcceptsOnlyAUsableLink() {
        registerVerified("check@example.com");
        service.forgotPassword(new ForgotPasswordCommand("check@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("check@example.com");

        service.checkResetToken(rawToken);
        service.checkResetToken(rawToken);
        for (String unusable : new String[] {"unknown-token", "", null}) {
            assertThatThrownBy(() -> service.checkResetToken(unusable))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
        }
        clock.advance(Duration.ofMinutes(61));
        assertThatThrownBy(() -> service.checkResetToken(rawToken))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
    }

    @Test
    void resetPasswordRejectsExpiredAndReusedTokensGenerically() {
        registerVerified("reset@example.com");
        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        String rawToken = passwordResetEmailSender.tokenFor("reset@example.com");

        clock.advance(Duration.ofMinutes(61));
        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(rawToken, "FreshStrong123")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);

        clock = new MutableClock(NOW);
        setUp();
        registerVerified("reset2@example.com");
        service.forgotPassword(new ForgotPasswordCommand("reset2@example.com"), Runnable::run);
        String second = passwordResetEmailSender.tokenFor("reset2@example.com");
        service.resetPassword(new ResetPasswordCommand(second, "FreshStrong123"));
        assertThatThrownBy(() -> service.resetPassword(new ResetPasswordCommand(second, "AnotherStrong123")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_RESET_TOKEN);
    }

    @Test
    void changePasswordVerifiesCurrentPasswordRevokesRefreshAndBumpsEpoch() {
        AuthResult session = registerVerifiedAndLogin("change@example.com");
        UUID userId = session.user().id();
        long before = service.sessionEpoch(userId);

        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, "wrong", "FreshStrong123")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);

        service.changePassword(new ChangePasswordCommand(userId, VALID_PASSWORD, "FreshStrong123"));

        RefreshToken refresh = refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken()))
                .orElseThrow();
        assertThat(passwordHasher.matches("FreshStrong123", authUsers.findById(userId).orElseThrow().passwordHash()))
                .isTrue();
        assertThat(refresh.isRevoked()).isTrue();
        assertThat(refresh.revokedReason()).isEqualTo(RefreshTokenRevocationReason.PASSWORD_CHANGED);
        assertThat(service.sessionEpoch(userId)).isEqualTo(before + 1);
    }

    /** Changing the password to itself would end every session for nothing: it is refused, nothing changes. */
    @Test
    void changePasswordRefusesTheCurrentPasswordAsTheNewOne() {
        AuthResult session = registerVerifiedAndLogin("same@example.com");
        UUID userId = session.user().id();
        long epoch = service.sessionEpoch(userId);

        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, VALID_PASSWORD, VALID_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode().name())
                .isEqualTo("PASSWORD_UNCHANGED");

        assertThat(service.sessionEpoch(userId)).isEqualTo(epoch);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken())).orElseThrow()
                .isRevoked()).isFalse();
    }

    /**
     * H-06 (#547): wrong current passwords on change-password meet the login throttle of the account and
     * client. From the fifth failure the pair waits, answered with the same generic error as a wrong password.
     */
    @Test
    void changePasswordThrottlesWrongCurrentPasswordsLikeFailedLogins() {
        AuthResult session = registerVerifiedAndLogin("change@example.com");
        UUID userId = session.user().id();
        long epoch = service.sessionEpoch(userId);

        for (int i = 0; i < 4; i++) {
            assertThatThrownBy(() -> service.changePassword(
                    new ChangePasswordCommand(userId, "wrong-password", NEW_PASSWORD, CLIENT)))
                    .isInstanceOf(AuthException.class)
                    .isNotInstanceOf(LoginLockedException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
        }
        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, "wrong-password", NEW_PASSWORD, CLIENT)))
                .isInstanceOf(LoginLockedException.class)
                .hasMessage(AuthErrorCode.CURRENT_PASSWORD_INCORRECT.defaultMessage())
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
        assertThat(loginFailures.retryAfter("change@example.com", CLIENT, clock.instant()))
                .isEqualTo(Duration.ofSeconds(30));

        // While the pair waits even the right current password is refused and not counted; nothing changes.
        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, VALID_PASSWORD, NEW_PASSWORD, CLIENT)))
                .isInstanceOf(LoginLockedException.class)
                .hasMessage(AuthErrorCode.CURRENT_PASSWORD_INCORRECT.defaultMessage());
        assertThat(failureCount("change@example.com", CLIENT)).isEqualTo(5);
        assertThat(passwordHasher.matches(VALID_PASSWORD, authUsers.findById(userId).orElseThrow().passwordHash()))
                .isTrue();
        assertThat(service.sessionEpoch(userId)).isEqualTo(epoch);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken())).orElseThrow()
                .isRevoked()).isFalse();

        // Once the wait has passed the right current password changes the password as before. It clears this
        // client's pair; the account counter stays, as after a successful login.
        clock.advance(Duration.ofSeconds(31));
        service.changePassword(new ChangePasswordCommand(userId, VALID_PASSWORD, NEW_PASSWORD, CLIENT));

        RefreshToken refresh = refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken()))
                .orElseThrow();
        assertThat(passwordHasher.matches(NEW_PASSWORD, authUsers.findById(userId).orElseThrow().passwordHash()))
                .isTrue();
        assertThat(refresh.revokedReason()).isEqualTo(RefreshTokenRevocationReason.PASSWORD_CHANGED);
        assertThat(service.sessionEpoch(userId)).isEqualTo(epoch + 1);
        assertThat(failureCount("change@example.com", CLIENT)).isZero();
        assertThat(accountFailureCount("change@example.com")).isEqualTo(5);
    }

    /**
     * H-06 (#547): login and change-password draw on one budget per account and client, so alternating the
     * endpoints gives no extra guesses, and a wait started on either one holds the other.
     */
    @Test
    void changePasswordAndLoginFailuresShareOneBudget() {
        AuthResult session = registerVerifiedAndLogin("shared@example.com");
        UUID userId = session.user().id();
        for (int i = 0; i < 2; i++) {
            assertThatThrownBy(() -> service.login(new LoginCommand("shared@example.com", "wrong-password", OTHER_CLIENT)))
                    .isInstanceOf(AuthException.class)
                    .isNotInstanceOf(LoginLockedException.class);
            assertThatThrownBy(() -> service.changePassword(
                    new ChangePasswordCommand(userId, "wrong-password", NEW_PASSWORD, OTHER_CLIENT)))
                    .isInstanceOf(AuthException.class)
                    .isNotInstanceOf(LoginLockedException.class);
        }
        assertThat(failureCount("shared@example.com", OTHER_CLIENT)).isEqualTo(4);
        assertThat(accountFailureCount("shared@example.com")).isEqualTo(4);

        // The fifth failure, on login, starts the pair's wait; change-password honours it, even with the right password.
        assertThatThrownBy(() -> service.login(new LoginCommand("shared@example.com", "wrong-password", OTHER_CLIENT)))
                .isInstanceOf(LoginLockedException.class);
        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, VALID_PASSWORD, NEW_PASSWORD, OTHER_CLIENT)))
                .isInstanceOf(LoginLockedException.class);

        // After the wait a sixth failure, on change-password, starts the next wait; login honours it.
        clock.advance(Duration.ofSeconds(31));
        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, "wrong-password", NEW_PASSWORD, OTHER_CLIENT)))
                .isInstanceOf(LoginLockedException.class);
        assertThatThrownBy(() -> service.login(new LoginCommand("shared@example.com", VALID_PASSWORD, OTHER_CLIENT)))
                .isInstanceOf(LoginLockedException.class);
        assertThat(failureCount("shared@example.com", OTHER_CLIENT)).isEqualTo(6);
        assertThat(accountFailureCount("shared@example.com")).isEqualTo(6);
        assertThat(passwordHasher.matches(VALID_PASSWORD, authUsers.findById(userId).orElseThrow().passwordHash()))
                .isTrue();
    }

    /** H-06 (#547): the account-wide wait for unknown clients covers change-password; a known client is exempt. */
    @Test
    void changePasswordFromAnUnknownClientWaitsForTheAccountTier() {
        AuthResult session = registerVerifiedAndLogin("tier@example.com");
        UUID userId = session.user().id();
        // 50 failures spread over 13 clients: no single client reaches its 5-failure tier.
        for (int i = 0; i < 50; i++) {
            String client = "203.0.113." + (10 + i / 4);
            assertThatThrownBy(() -> service.login(new LoginCommand("tier@example.com", "wrong-password", client)))
                    .isInstanceOf(AuthException.class);
        }

        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, VALID_PASSWORD, NEW_PASSWORD, OTHER_CLIENT)))
                .isInstanceOf(LoginLockedException.class);
        assertThat(failureCount("tier@example.com", OTHER_CLIENT)).isZero();

        // CLIENT logged in successfully, so it is known for the account and only its own pair applies.
        service.changePassword(new ChangePasswordCommand(userId, VALID_PASSWORD, NEW_PASSWORD, CLIENT));
        assertThat(passwordHasher.matches(NEW_PASSWORD, authUsers.findById(userId).orElseThrow().passwordHash()))
                .isTrue();
    }

    /** A change-password without a client key uses the account's shared unknown-client pair, as a login does. */
    @Test
    void changePasswordWithoutAClientKeyUsesTheSharedUnknownClient() {
        AuthResult session = registerVerifiedAndLogin("nokey@example.com");
        UUID userId = session.user().id();
        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, "wrong-password", NEW_PASSWORD)))
                .isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.changePassword(
                new ChangePasswordCommand(userId, "wrong-password", NEW_PASSWORD, " ")))
                .isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.login(new LoginCommand("nokey@example.com", "wrong-password", null)))
                .isInstanceOf(AuthException.class);

        assertThat(failureCount("nokey@example.com", LoginFailureTracker.UNKNOWN_CLIENT)).isEqualTo(3);
    }

    @Test
    void loginRejectsInactiveUser() {
        AuthUser suspended = new AuthUser(UUID.randomUUID(), "banned@example.com",
                passwordHasher.hash(VALID_PASSWORD), AuthUserStatus.SUSPENDED, null, Set.of(USER_ROLE), NOW, 0L);
        authUsers.save(suspended);

        assertThatThrownBy(() -> service.login(new LoginCommand("banned@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.USER_NOT_ACTIVE);
    }

    @Test
    void refreshRotatesTokenAndRevokesOld() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");
        String oldHash = refreshTokenHasher.hash(initial.refreshToken());
        RefreshToken oldToken = refreshTokens.findByTokenHash(oldHash).orElseThrow();

        AuthResult refreshed = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        RefreshToken rotated = refreshTokens.findByTokenHash(oldHash).orElseThrow();
        RefreshToken child = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(refreshed.refreshToken()))
                .orElseThrow();

        assertThat(refreshed.refreshToken()).isNotEqualTo(initial.refreshToken());
        assertThat(rotated.isRevoked()).isTrue();
        assertThat(rotated.revokedReason()).isEqualTo(RefreshTokenRevocationReason.ROTATED);
        assertThat(rotated.revokedAt()).isEqualTo(NOW);
        assertThat(child.tokenFamilyId()).isEqualTo(oldToken.tokenFamilyId());
        assertThat(child.parentTokenId()).isEqualTo(oldToken.id());
        assertThat(child.isRevoked()).isFalse();
    }

    /** CL-F15 v3: a valid refresh keeps the client known; nothing else on the refresh path does. */
    @Test
    void aSuccessfulRefreshMakesTheClientKnownAndAFailedOneDoesNot() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");
        String phone = "2001:db8:aa:bb:0:0:0:0/64";
        String known = loginFailures.knownKey(loginFailures.digest("user@example.com"), loginFailures.digest(phone));
        assertThat(throttleStore.keys()).doesNotContain(known);

        // A refresh without an identified client marks nothing.
        AuthResult second = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        assertThat(throttleStore.keys()).noneMatch(key -> key.endsWith(":" + loginFailures.digest(phone)));

        // A valid refresh from the phone makes it known: the account wait no longer applies to it.
        AuthResult third = service.refresh(new RefreshTokenCommand(second.refreshToken(), phone));
        assertThat(throttleStore.keys()).contains(known);
        for (int i = 0; i < LoginThrottlePolicy.ACCOUNT_FIRST_CAP; i++) {
            loginFailures.recordFailure("user@example.com", "203.0.113." + (i % 200), clock.instant());
        }
        assertThat(loginFailures.retryAfter("user@example.com", phone, clock.instant())).isZero();
        assertThat(loginFailures.retryAfter("user@example.com", "198.18.0.1", clock.instant()))
                .isEqualTo(LoginThrottlePolicy.ACCOUNT_FIRST_DELAY);

        // A reused (revoked) token, an unknown token and a wrong password never establish a client.
        String laptop = "192.0.2.77";
        String laptopKnown = loginFailures.knownKey(loginFailures.digest("user@example.com"), loginFailures.digest(laptop));
        String reused = second.refreshToken();
        clock.advance(REFRESH_REUSE_GRACE.plusSeconds(1));
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(reused, laptop))).isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand("not-a-token", laptop))).isInstanceOf(AuthException.class);
        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", "wrong-password", laptop)))
                .isInstanceOf(AuthException.class);
        assertThat(throttleStore.keys()).doesNotContain(laptopKnown);
        assertThat(third.refreshToken()).isNotEqualTo(second.refreshToken());
    }

    @Test
    void rotatedTokenReuseRevokesActiveFamilyAndReturnsGenericError() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");
        AuthResult refreshed = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        String presentedToken = initial.refreshToken();
        clock.advance(REFRESH_REUSE_GRACE.plusSeconds(1));

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(presentedToken)))
                .isInstanceOf(AuthException.class)
                .hasMessage(AuthErrorCode.INVALID_REFRESH_TOKEN.defaultMessage())
                .hasMessageNotContaining(presentedToken)
                .hasMessageNotContaining(refreshTokenHasher.hash(presentedToken))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);

        RefreshToken reused = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(initial.refreshToken()))
                .orElseThrow();
        RefreshToken activeChild = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(refreshed.refreshToken()))
                .orElseThrow();
        assertThat(reused.isReusedDetected()).isTrue();
        assertThat(reused.revokedReason()).isEqualTo(RefreshTokenRevocationReason.ROTATED);
        assertThat(activeChild.isRevoked()).isTrue();
        assertThat(activeChild.revokedReason()).isEqualTo(RefreshTokenRevocationReason.REUSE_DETECTED);
        assertThat(activeChild.revokedAt()).isEqualTo(clock.instant());
    }

    @Test
    void aRotatedTokenPresentedAgainInsideTheWindowGetsTheSameUnusedSuccessorOnce() {
        AuthResult initial = registerVerifiedAndLogin("grace@example.com");
        UUID userId = initial.user().id();
        AuthResult rotated = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        long epoch = service.sessionEpoch(userId);
        clock.advance(REFRESH_REUSE_GRACE);

        AuthResult replayed = service.refresh(new RefreshTokenCommand(initial.refreshToken()));

        assertThat(replayed.refreshToken()).isEqualTo(rotated.refreshToken());
        assertThat(replayed.refreshTokenExpiresAt()).isEqualTo(rotated.refreshTokenExpiresAt());
        // Exported as auth_refresh_grace_replay_total.
        assertThat(meters.get("auth.refresh.grace.replay").counter().count()).isEqualTo(1.0);
        assertThat(replayed.accessToken()).isNotBlank();
        assertThat(refreshTokens.countActiveForUser(userId, clock.instant())).isEqualTo(1);
        assertThat(service.sessionEpoch(userId)).isEqualTo(epoch);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(initial.refreshToken())).orElseThrow()
                .isReusedDetected()).isFalse();
        // The successor works as usual afterwards.
        assertThat(service.refresh(new RefreshTokenCommand(replayed.refreshToken())).refreshToken()).isNotBlank();
    }

    @Test
    void aSecondReplayOfTheSameRotatedTokenIsReuse() {
        AuthResult initial = registerVerifiedAndLogin("grace-twice@example.com");
        UUID userId = initial.user().id();
        AuthResult rotated = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        long epoch = service.sessionEpoch(userId);

        assertReuse(initial.refreshToken(), userId, epoch);
        assertThat(meters.get("auth.refresh.grace.replay").counter().count()).isEqualTo(1.0);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(rotated.refreshToken())).orElseThrow()
                .revokedReason()).isEqualTo(RefreshTokenRevocationReason.REUSE_DETECTED);
    }

    @Test
    void aReplayAfterTheWindowIsReuse() {
        AuthResult initial = registerVerifiedAndLogin("grace-late@example.com");
        UUID userId = initial.user().id();
        service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        long epoch = service.sessionEpoch(userId);
        clock.advance(REFRESH_REUSE_GRACE.plusMillis(1));

        assertReuse(initial.refreshToken(), userId, epoch);
    }

    @Test
    void aReplayAfterTheSuccessorWasUsedIsReuse() {
        AuthResult initial = registerVerifiedAndLogin("grace-used@example.com");
        UUID userId = initial.user().id();
        AuthResult rotated = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        service.refresh(new RefreshTokenCommand(rotated.refreshToken()));
        long epoch = service.sessionEpoch(userId);

        assertReuse(initial.refreshToken(), userId, epoch);
    }

    /** The session was ended by its owner: no successor is handed out, and nothing else is ended either. */
    @Test
    void aReplayAfterTheSuccessorWasSignedOutIsRefusedAndSignsNobodyOut() {
        AuthResult initial = registerVerifiedAndLogin("grace-out@example.com");
        UUID userId = initial.user().id();
        AuthResult rotated = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        service.logout(new LogoutCommand(rotated.refreshToken()));
        AuthResult other = service.login(new LoginCommand("grace-out@example.com", VALID_PASSWORD, CLIENT));
        long epoch = service.sessionEpoch(userId);

        assertRefusedWithoutReuse(initial.refreshToken(), userId, epoch);
        assertThat(service.refresh(new RefreshTokenCommand(other.refreshToken())).refreshToken()).isNotBlank();
    }

    /**
     * Reuse ends the family once. Replaying the same old token (or another one of that family) afterwards
     * finds nothing left to protect: it must not sign the user out of their new sessions again and again.
     */
    @Test
    void anOldTokenReplayedAfterItsFamilyEndedSignsNobodyOutAgain() {
        AuthResult initial = registerVerifiedAndLogin("replayed-often@example.com");
        UUID userId = initial.user().id();
        AuthResult rotated = service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        service.refresh(new RefreshTokenCommand(rotated.refreshToken()));
        clock.advance(REFRESH_REUSE_GRACE.plusSeconds(1));
        assertReuse(initial.refreshToken(), userId, service.sessionEpoch(userId));
        AuthResult newSession = service.login(new LoginCommand("replayed-often@example.com", VALID_PASSWORD, CLIENT));
        long epoch = service.sessionEpoch(userId);

        for (int i = 0; i < 3; i++) {
            assertRefusedWithoutReuse(initial.refreshToken(), userId, epoch);
            assertRefusedWithoutReuse(rotated.refreshToken(), userId, epoch);
        }

        assertThat(service.refresh(new RefreshTokenCommand(newSession.refreshToken())).refreshToken()).isNotBlank();
    }

    private void assertRefusedWithoutReuse(String presented, UUID userId, long epochBefore) {
        boolean reusedBefore = refreshTokens.findByTokenHash(refreshTokenHasher.hash(presented)).orElseThrow()
                .isReusedDetected();
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(presented)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(presented)).orElseThrow()
                .isReusedDetected()).isEqualTo(reusedBefore);
        assertThat(service.sessionEpoch(userId)).isEqualTo(epochBefore);
    }

    @Test
    void withTheWindowOffEveryReplayIsReuse() {
        service = new AuthApplicationService(authUsers,
                name -> name == RoleName.USER ? Optional.of(USER_ROLE) : Optional.empty(), refreshTokens,
                passwordResetTokens, outbox, inbox, passwordHasher,
                accessTokens, refreshTokenHasher,
                new FakeSecureTokenGenerator(), loginFailures, verificationResendLimiter, passwordResetLimiter,
                emailVerificationSender, passwordResetEmailSender, new PasswordPolicy(),
                new RegistrationGateService(openRegistration(), registrationInvites, refreshTokenHasher, clock),
                clock, transactions, Duration.ofDays(30), Duration.ofDays(90), Duration.ofHours(24),
                Duration.ofHours(1), raw -> "next-" + raw, Duration.ZERO, new SimpleMeterRegistry(),
                registrationInvites, registrationMailLimiter, noticeSender, LoginThrottleTestKeys.CURRENT, true);
        AuthResult initial = registerVerifiedAndLogin("grace-off@example.com");
        UUID userId = initial.user().id();
        service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        long epoch = service.sessionEpoch(userId);

        assertReuse(initial.refreshToken(), userId, epoch);
    }

    @Test
    void aWindowLongerThanAMinuteStopsTheStart() {
        assertThatThrownBy(() -> new AuthApplicationService(authUsers,
                name -> Optional.empty(), refreshTokens, passwordResetTokens, outbox, inbox, passwordHasher,
                new FakeAccessTokenIssuer(), refreshTokenHasher, new FakeSecureTokenGenerator(),
                loginFailures, verificationResendLimiter, passwordResetLimiter, emailVerificationSender,
                passwordResetEmailSender, new PasswordPolicy(),
                new RegistrationGateService(openRegistration(), registrationInvites, refreshTokenHasher, clock),
                clock, transactions, Duration.ofDays(30), Duration.ofDays(90), Duration.ofHours(24),
                Duration.ofHours(1), raw -> "next-" + raw, Duration.ofSeconds(61), new SimpleMeterRegistry(),
                registrationInvites, registrationMailLimiter, noticeSender, LoginThrottleTestKeys.CURRENT, true))
                .isInstanceOf(IllegalStateException.class);
    }

    private void assertReuse(String presented, UUID userId, long epochBefore) {
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(presented)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(presented)).orElseThrow()
                .isReusedDetected()).isTrue();
        assertThat(refreshTokens.countActiveForUser(userId, clock.instant())).isZero();
        assertThat(service.sessionEpoch(userId)).isEqualTo(epochBefore + 1);
    }

    /** A token its owner or an operator ended is no sign of theft: presenting it again changes nothing. */
    @Test
    void replayingATokenThatWasNotRotatedAwayIsRefusedWithoutReuseDetection() {
        AuthResult signedOut = registerVerifiedAndLogin("replay@example.com");
        UUID userId = signedOut.user().id();
        service.logout(new LogoutCommand(signedOut.refreshToken()));
        AuthResult endedEverywhere = service.login(new LoginCommand("replay@example.com", VALID_PASSWORD, CLIENT));
        service.logoutAll(userId);
        AuthResult endedByPassword = service.login(new LoginCommand("replay@example.com", VALID_PASSWORD, CLIENT));
        service.changePassword(new ChangePasswordCommand(userId, VALID_PASSWORD, NEW_PASSWORD, CLIENT));
        AuthResult current = service.login(new LoginCommand("replay@example.com", NEW_PASSWORD, CLIENT));
        long epoch = service.sessionEpoch(userId);

        for (AuthResult ended : List.of(signedOut, endedEverywhere, endedByPassword)) {
            assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(ended.refreshToken())))
                    .isInstanceOf(AuthException.class)
                    .extracting(ex -> ((AuthException) ex).errorCode())
                    .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
            assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash(ended.refreshToken())).orElseThrow()
                    .isReusedDetected()).isFalse();
        }

        assertThat(service.sessionEpoch(userId)).isEqualTo(epoch);
        assertThat(service.refresh(new RefreshTokenCommand(current.refreshToken())).refreshToken()).isNotBlank();
    }

    @Test
    void refreshRejectsUnknownToken() {
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand("does-not-exist")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
    }

    @Test
    void refreshRejectsExpiredToken() {
        UUID userId = UUID.randomUUID();
        authUsers.save(new AuthUser(userId, "user@example.com",
                passwordHasher.hash(VALID_PASSWORD), AuthUserStatus.ACTIVE, null, Set.of(USER_ROLE), NOW, 0L));
        RefreshToken expired =
                RefreshToken.issueRoot(userId, refreshTokenHasher.hash("expired-token"), NOW.minusSeconds(1), NOW);
        RefreshToken activeSibling =
                RefreshToken.issueChild(expired, refreshTokenHasher.hash("active-token"), NOW.plusSeconds(3600));
        refreshTokens.save(expired);
        refreshTokens.save(activeSibling);

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand("expired-token")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash("expired-token")))
                .get()
                .extracting(RefreshToken::isReusedDetected)
                .isEqualTo(false);
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash("active-token")))
                .get()
                .extracting(RefreshToken::isRevoked)
                .isEqualTo(false);
    }

    @Test
    void loginStartsFamilyWithFamilyStartedAtEqualToIssueTime() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");

        RefreshToken root = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(initial.refreshToken()))
                .orElseThrow();
        assertThat(root.familyStartedAt()).isEqualTo(NOW);
        assertThat(root.parentTokenId()).isNull();
    }

    @Test
    void rotatedChildPreservesFamilyStartedAt() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");
        Instant familyStart = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(initial.refreshToken()))
                .orElseThrow()
                .familyStartedAt();

        // Rotate later in the session: the child must keep the ORIGINAL family start,
        // so rotation never extends the absolute lifetime.
        clock.advance(Duration.ofDays(10));
        AuthResult refreshed = service.refresh(new RefreshTokenCommand(initial.refreshToken()));

        RefreshToken child = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(refreshed.refreshToken()))
                .orElseThrow();
        assertThat(child.familyStartedAt()).isEqualTo(familyStart).isEqualTo(NOW);
    }

    @Test
    void refreshWithinAbsoluteLifetimeSucceedsAndKeepsFamilyStart() {
        UUID userId = UUID.randomUUID();
        authUsers.save(new AuthUser(userId, "user@example.com",
                passwordHasher.hash(VALID_PASSWORD), AuthUserStatus.ACTIVE, null, Set.of(USER_ROLE), NOW, 0L));
        // Family started 89 days ago (within the 90-day cap); the current token's sliding
        // TTL is still valid, so refresh must succeed and the child keeps the family start.
        Instant familyStart = NOW.minus(Duration.ofDays(89));
        RefreshToken current = RefreshToken.issueRoot(
                userId, refreshTokenHasher.hash("within-cap"), NOW.plusSeconds(3600), familyStart);
        refreshTokens.save(current);

        AuthResult refreshed = service.refresh(new RefreshTokenCommand("within-cap"));

        RefreshToken child = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(refreshed.refreshToken()))
                .orElseThrow();
        assertThat(child.familyStartedAt()).isEqualTo(familyStart);
        assertThat(child.isRevoked()).isFalse();
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash("within-cap")))
                .get()
                .extracting(RefreshToken::revokedReason)
                .isEqualTo(RefreshTokenRevocationReason.ROTATED);
    }

    @Test
    void refreshAfterAbsoluteLifetimeFailsGenericallyRevokesFamilyAndIssuesNoChild() {
        UUID userId = UUID.randomUUID();
        authUsers.save(new AuthUser(userId, "user@example.com",
                passwordHasher.hash(VALID_PASSWORD), AuthUserStatus.ACTIVE, null, Set.of(USER_ROLE), NOW, 0L));
        // The current token's sliding TTL is still valid, but the family started 91 days
        // ago — past the 90-day absolute cap. This must be treated as expiry, NOT reuse.
        RefreshToken current = RefreshToken.issueRoot(
                userId,
                refreshTokenHasher.hash("aged-token"),
                NOW.plusSeconds(3600),
                NOW.minus(Duration.ofDays(91)));
        refreshTokens.save(current);

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand("aged-token")))
                .isInstanceOf(AuthException.class)
                .hasMessage(AuthErrorCode.INVALID_REFRESH_TOKEN.defaultMessage())
                .hasMessageNotContaining("aged-token")
                .hasMessageNotContaining(refreshTokenHasher.hash("aged-token"))
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);

        RefreshToken aged = refreshTokens.findByTokenHash(refreshTokenHasher.hash("aged-token")).orElseThrow();
        // Family revoked as natural absolute expiry — not reuse detection.
        assertThat(aged.isRevoked()).isTrue();
        assertThat(aged.revokedReason()).isEqualTo(RefreshTokenRevocationReason.EXPIRED_CLEANUP);
        assertThat(aged.isReusedDetected()).isFalse();
        // No child was issued (the generator was never called → no "refresh-token-1").
        assertThat(refreshTokens.findByTokenHash(refreshTokenHasher.hash("refresh-token-1"))).isEmpty();
    }

    @Test
    void logoutRevokesToken() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");

        service.logout(new LogoutCommand(initial.refreshToken()));

        RefreshToken token = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(initial.refreshToken()))
                .orElseThrow();
        assertThat(token.isRevoked()).isTrue();
        assertThat(token.revokedReason()).isEqualTo(RefreshTokenRevocationReason.LOGOUT);
        assertThat(token.revokedAt()).isEqualTo(NOW);

        service.logout(new LogoutCommand(initial.refreshToken()));
        assertThat(token.revokedReason()).isEqualTo(RefreshTokenRevocationReason.LOGOUT);
    }

    @Test
    void logoutIsIdempotentForUnknownToken() {
        service.logout(new LogoutCommand("never-issued"));
        // No exception thrown.
    }

    /**
     * AU-1: a sign-out can carry a token that a refresh has already replaced: the refresh's answer was lost, or
     * somebody else refreshed first. It ends the session all the same, and no other.
     */
    @Test
    void aSignOutWithAReplacedTokenEndsItsSessionAndNoOther() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        AuthResult otherDevice = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));
        long epoch = service.sessionEpoch(session.user().id());
        AuthResult refreshed = service.refresh(new RefreshTokenCommand(session.refreshToken()));

        assertThat(service.logout(new LogoutCommand(session.refreshToken()))).isTrue();

        assertThat(tokenOf(refreshed).revokedReason()).isEqualTo(RefreshTokenRevocationReason.LOGOUT);
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(refreshed.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
        // A sign-out, not a theft: the replaced token keeps its reason and nothing else of the account ends.
        assertThat(tokenOf(session).revokedReason()).isEqualTo(RefreshTokenRevocationReason.ROTATED);
        assertThat(tokenOf(session).isReusedDetected()).isFalse();
        assertThat(service.sessionEpoch(session.user().id())).isEqualTo(epoch);
        assertThat(outbox.sessionsRevoked).isEmpty();
        assertThat(service.refresh(new RefreshTokenCommand(otherDevice.refreshToken())).refreshToken()).isNotBlank();
    }

    /** C27 holds for a replaced token as well, as long as its session goes on. */
    @Test
    void aSignOutWithAReplacedTokenExpectingAnotherAccountEndsNothing() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        AuthResult otherDevice = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));
        AuthResult refreshed = service.refresh(new RefreshTokenCommand(session.refreshToken()));

        assertThat(service.logout(new LogoutCommand(session.refreshToken(), UUID.randomUUID()))).isFalse();
        assertThat(tokenOf(refreshed).isRevoked()).isFalse();

        assertThat(service.logout(new LogoutCommand(session.refreshToken(), session.user().id()))).isTrue();
        assertThat(tokenOf(refreshed).isRevoked()).isTrue();
        // This session is over, so nothing is left to protect; that another device is signed in does not matter.
        assertThat(service.logout(new LogoutCommand(session.refreshToken(), UUID.randomUUID()))).isTrue();
        assertThat(tokenOf(otherDevice).isRevoked()).isFalse();
    }

    /** As for a refresh: a replaced token past its own lifetime no longer says anything about its session. */
    @Test
    void aSignOutWithAnExpiredReplacedTokenEndsNothing() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        clock.advance(Duration.ofDays(10));
        AuthResult refreshed = service.refresh(new RefreshTokenCommand(session.refreshToken()));
        clock.advance(Duration.ofDays(21));

        assertThat(service.logout(new LogoutCommand(session.refreshToken()))).isTrue();
        assertThat(service.logout(new LogoutCommand(session.refreshToken(), UUID.randomUUID()))).isTrue();

        assertThat(tokenOf(refreshed).isRevoked()).isFalse();
    }

    // --- Session epoch (access-token revocation) --------------------------

    @Test
    void newlyRegisteredUserStartsAtSessionEpochZero() {
        RegisterResult result = service.register(new RegisterCommand("epoch@example.com", VALID_PASSWORD));

        assertThat(result.user().sessionEpoch()).isZero();
        assertThat(service.sessionEpoch(result.user().id())).isZero();
    }

    @Test
    void singleDeviceLogoutDoesNotBumpSessionEpoch() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");
        UUID userId = initial.user().id();
        long before = service.sessionEpoch(userId);

        service.logout(new LogoutCommand(initial.refreshToken()));

        // Per-device logout must not invalidate the user's other devices' access tokens.
        assertThat(service.sessionEpoch(userId)).isEqualTo(before);
    }

    @Test
    void refreshTokenReuseBumpsSessionEpoch() {
        AuthResult initial = registerVerifiedAndLogin("user@example.com");
        UUID userId = initial.user().id();
        service.refresh(new RefreshTokenCommand(initial.refreshToken()));
        long before = service.sessionEpoch(userId);
        clock.advance(REFRESH_REUSE_GRACE.plusSeconds(1));

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(initial.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);

        // A compromised family also revokes outstanding access tokens via an epoch bump.
        assertThat(service.sessionEpoch(userId)).isEqualTo(before + 1);
    }

    @Test
    void suspensionBumpsSessionEpoch() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();
        long before = service.sessionEpoch(userId);

        service.handleUserSuspended(suspendedEvent(userId, NOW));

        assertThat(service.sessionEpoch(userId)).isEqualTo(before + 1);
    }

    @Test
    void logoutAllRevokesEveryFamilyAndBumpsSessionEpoch() {
        AuthResult first = registerVerifiedAndLogin("user@example.com");
        AuthResult second = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));
        UUID userId = first.user().id();
        long before = service.sessionEpoch(userId);

        service.logoutAll(userId);

        RefreshToken firstToken = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(first.refreshToken())).orElseThrow();
        RefreshToken secondToken = refreshTokens
                .findByTokenHash(refreshTokenHasher.hash(second.refreshToken())).orElseThrow();
        assertThat(firstToken.isRevoked()).isTrue();
        assertThat(firstToken.revokedReason()).isEqualTo(RefreshTokenRevocationReason.LOGOUT);
        assertThat(secondToken.isRevoked()).isTrue();
        assertThat(secondToken.revokedReason()).isEqualTo(RefreshTokenRevocationReason.LOGOUT);
        assertThat(service.sessionEpoch(userId)).isEqualTo(before + 1);
    }

    // --- Sessions: the sid claim, ended sessions, a sign-out that expects an account -----

    @Test
    void everyAccessTokenOfASessionNamesItsRefreshTokenFamily() {
        AuthResult login = registerVerifiedAndLogin("user@example.com");
        UUID family = familyOf(login.refreshToken());

        service.refresh(new RefreshTokenCommand(login.refreshToken()));

        assertThat(accessTokens.sessions).containsExactly(family, family);
    }

    @Test
    void signingOutEverywhereRecordsThatEverySessionEnded() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");

        service.logoutAll(session.user().id());

        assertThat(outbox.sessionsRevoked).singleElement().satisfies(event -> {
            assertThat(event.userId()).isEqualTo(session.user().id());
            assertThat(event.reason()).isEqualTo(Reason.SIGN_OUT_EVERYWHERE);
            assertThat(event.endedSessionId()).isNull();
            assertThat(event.occurredAt()).isEqualTo(NOW);
            assertThat(event.eventId()).isNotNull();
        });
    }

    @Test
    void changingThePasswordRecordsThatEverySessionEnded() {
        UUID userId = registerVerifiedAndLogin("user@example.com").user().id();

        service.changePassword(new ChangePasswordCommand(userId, VALID_PASSWORD, "Testtest-testtest-2B"));

        assertThat(outbox.sessionsRevoked).singleElement().satisfies(event -> {
            assertThat(event.reason()).isEqualTo(Reason.PASSWORD_CHANGED);
            assertThat(event.endedSessionId()).isNull();
        });
    }

    @Test
    void resettingThePasswordRecordsThatEverySessionEndedAlsoWithoutOne() {
        registerVerified("reset@example.com");

        service.forgotPassword(new ForgotPasswordCommand("reset@example.com"), Runnable::run);
        service.resetPassword(new ResetPasswordCommand(passwordResetEmailSender.tokenFor("reset@example.com"),
                "Testtest-testtest-2B"));

        assertThat(outbox.sessionsRevoked).singleElement().satisfies(event -> {
            assertThat(event.reason()).isEqualTo(Reason.PASSWORD_RESET);
            assertThat(event.endedSessionId()).isNull();
        });
    }

    @Test
    void aReplayedRefreshTokenRecordsTheOneSessionItEnded() {
        AuthResult login = registerVerifiedAndLogin("user@example.com");
        AuthResult rotated = service.refresh(new RefreshTokenCommand(login.refreshToken()));
        service.refresh(new RefreshTokenCommand(rotated.refreshToken()));

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(login.refreshToken())))
                .isInstanceOf(AuthException.class);

        assertThat(outbox.sessionsRevoked).singleElement().satisfies(event -> {
            assertThat(event.reason()).isEqualTo(Reason.REFRESH_TOKEN_REUSE);
            assertThat(event.endedSessionId()).isEqualTo(familyOf(login.refreshToken()));
        });
    }

    @Test
    void signingOutOfOneDeviceOrASuspensionRecordsNoEndedSessions() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        service.logout(new LogoutCommand(session.refreshToken()));
        service.handleUserSuspended(suspendedEvent(session.user().id(), NOW));

        assertThat(outbox.sessionsRevoked).isEmpty();
    }

    @Test
    void aSignOutExpectingAnotherAccountEndsNothing() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");

        boolean revoked = service.logout(new LogoutCommand(session.refreshToken(), UUID.randomUUID()));

        assertThat(revoked).isFalse();
        assertThat(tokenOf(session).isRevoked()).isFalse();
    }

    @Test
    void aSignOutExpectingTheSessionsAccountOrWithAnEndedSessionWorksAsBefore() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");

        assertThat(service.logout(new LogoutCommand(session.refreshToken(), session.user().id()))).isTrue();
        assertThat(tokenOf(session).isRevoked()).isTrue();
        // The session has ended: whatever account the client expects, nothing is left to protect.
        assertThat(service.logout(new LogoutCommand(session.refreshToken(), UUID.randomUUID()))).isTrue();
        assertThat(service.logout(new LogoutCommand("never-issued", UUID.randomUUID()))).isTrue();
    }

    // --- Appeal session (C1) ---------------------------------------------------------------

    @Test
    void aSuspendedAccountGetsAnAppealTokenAndNoSession() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();
        service.handleUserSuspended(suspendedEvent(userId, NOW));
        int refreshTokensBefore = refreshTokens.byHash.size();

        AuthResult appeal = service.appealSession(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));

        assertThat(appeal.accessToken()).isEqualTo("appeal-" + userId);
        assertThat(appeal.refreshToken()).isNull();
        assertThat(appeal.refreshTokenExpiresAt()).isNull();
        assertThat(appeal.user().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        assertThat(accessTokens.appealSessions).containsExactly(userId);
        assertThat(refreshTokens.byHash.size()).isEqualTo(refreshTokensBefore);
    }

    @Test
    void anActiveAccountGetsNoAppealSession() {
        registerVerified("user@example.com");

        assertThatThrownBy(() -> service.appealSession(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.ACCOUNT_NOT_SUSPENDED);
        assertThat(accessTokens.appealSessions).isEmpty();
    }

    /**
     * #994 merge with #988: an appeal session checks the password like sign-in, so an account left without one
     * gets none for any password (either registrant's, or the sentinel's text), after one dummy comparison.
     */
    @Test
    void anAccountWithoutAPasswordGetsNoAppealSession() {
        service.register(new RegisterCommand("appeal-cleared@example.com", VALID_PASSWORD));
        service.register(new RegisterCommand("appeal-cleared@example.com", NEW_PASSWORD));
        assertThat(authUsers.findByEmail("appeal-cleared@example.com").orElseThrow().hasUsablePassword()).isFalse();

        for (String password : List.of(VALID_PASSWORD, NEW_PASSWORD, AuthUser.UNUSABLE_PASSWORD_HASH)) {
            int comparisons = passwordHasher.comparisons();
            int dummy = passwordHasher.comparedWithoutAccount.size();
            assertThatThrownBy(() -> service.appealSession(
                    new LoginCommand("appeal-cleared@example.com", password, CLIENT)))
                    .isInstanceOf(AuthException.class)
                    .extracting(e -> ((AuthException) e).errorCode())
                    .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
            assertThat(passwordHasher.comparisons() - comparisons).as(password).isEqualTo(1);
            assertThat(passwordHasher.comparedWithoutAccount.size() - dummy).as(password).isEqualTo(1);
        }
    }

    @Test
    void aWrongPasswordForAnAppealSessionCountsOnTheSignInBudget() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        service.handleUserSuspended(suspendedEvent(session.user().id(), NOW));

        assertThatThrownBy(() -> service.appealSession(new LoginCommand("user@example.com", "wrong-password", CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_CREDENTIALS);
        assertThat(failureCount("user@example.com", CLIENT)).isEqualTo(1);
    }

    @Test
    void sessionEpochLookupRejectsUnknownUser() {
        assertThatThrownBy(() -> service.sessionEpoch(UUID.randomUUID()))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.USER_NOT_FOUND);
    }

    // --- Moderation status sync (parkio.moderation.action) ---------------

    @Test
    void userSuspendedEventSetsStatusSuspendedAndRevokesActiveRefreshTokens() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        AuthResult secondSession = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));
        UUID userId = session.user().id();

        UserSuspendedEvent suspend = suspendedEvent(userId, NOW);
        service.handleUserSuspended(suspend);

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
        // Every active token across all of the user's families is revoked.
        RefreshToken first = refreshTokens.findByTokenHash(
                refreshTokenHasher.hash(session.refreshToken())).orElseThrow();
        RefreshToken second = refreshTokens.findByTokenHash(
                refreshTokenHasher.hash(secondSession.refreshToken())).orElseThrow();
        assertThat(first.isRevoked()).isTrue();
        assertThat(first.revokedReason()).isEqualTo(RefreshTokenRevocationReason.ADMIN_REVOKED);
        assertThat(second.isRevoked()).isTrue();
        assertThat(second.revokedReason()).isEqualTo(RefreshTokenRevocationReason.ADMIN_REVOKED);
    }

    @Test
    void suspendedUserCannotLogin() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        service.handleUserSuspended(suspendedEvent(session.user().id(), NOW));

        assertThatThrownBy(() -> service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT)))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.USER_NOT_ACTIVE);
    }

    @Test
    void refreshingASessionTheSuspensionEndedSaysTheAccountIsNotActive() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        service.handleUserSuspended(suspendedEvent(session.user().id(), NOW));

        // The suspension ended the session; the client is told why, so it can offer the appeal instead of
        // signing in again.
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(session.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.USER_NOT_ACTIVE);
    }

    @Test
    void aSessionEndedBeforeTheSuspensionIsStillRefusedAsInvalid() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        service.logout(new LogoutCommand(session.refreshToken()));
        clock.advance(Duration.ofMinutes(1));
        service.handleUserSuspended(suspendedEvent(session.user().id(), clock.instant()));

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(session.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
    }

    @Test
    void aRestoredAccountsEndedSessionIsRefusedAsInvalid() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();
        service.handleUserSuspended(suspendedEvent(userId, NOW));
        clock.advance(Duration.ofMinutes(1));
        service.handleUserRestored(restoredEvent(userId, clock.instant()));

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(session.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
    }

    @Test
    void suspendedUserCannotRefreshEvenWithSurvivingActiveToken() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();
        service.handleUserSuspended(suspendedEvent(userId, NOW));

        // Defence in depth: a token that somehow survived revocation still fails the
        // account-status check on refresh.
        RefreshToken surviving =
                RefreshToken.issueRoot(userId, refreshTokenHasher.hash("surviving-token"), NOW.plusSeconds(3600), NOW);
        refreshTokens.save(surviving);

        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand("surviving-token")))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.USER_NOT_ACTIVE);
    }

    @Test
    void userRestoredEventReactivatesLoginButDoesNotResurrectOldRefreshTokens() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();
        service.handleUserSuspended(suspendedEvent(userId, NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, NOW));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
        // Login works again...
        AuthResult fresh = service.login(new LoginCommand("user@example.com", VALID_PASSWORD, CLIENT));
        assertThat(fresh.accessToken()).isNotBlank();
        // ...but the pre-suspension refresh token stays revoked.
        assertThatThrownBy(() -> service.refresh(new RefreshTokenCommand(session.refreshToken())))
                .isInstanceOf(AuthException.class)
                .extracting(e -> ((AuthException) e).errorCode())
                .isEqualTo(AuthErrorCode.INVALID_REFRESH_TOKEN);
    }

    @Test
    void aRestoredAccountThatNeverVerifiedWaitsForItsVerificationAgain() {
        service.register(new RegisterCommand("pending-restored@example.com", VALID_PASSWORD));
        UUID userId = authUsers.findByEmail("pending-restored@example.com").orElseThrow().id();
        service.handleUserSuspended(suspendedEvent(userId, NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, NOW));

        assertThat(authUsers.findById(userId).orElseThrow().status())
                .isEqualTo(AuthUserStatus.PENDING_VERIFICATION);
        // "Forgot password" is a way out again: its link proves the address (D-D3).
        service.forgotPassword(new ForgotPasswordCommand("pending-restored@example.com"), Runnable::run);
        String link = passwordResetEmailSender.tokenFor("pending-restored@example.com");
        assertThat(link).isNotNull();
        service.resetPassword(new ResetPasswordCommand(link, NEW_PASSWORD));
        assertThat(service.login(new LoginCommand("pending-restored@example.com", NEW_PASSWORD, CLIENT))
                .accessToken()).isNotBlank();
    }

    @Test
    void staleRestoreDoesNotOverrideNewerSuspension() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();

        service.handleUserSuspended(suspendedEvent(userId, NOW));
        // An older restore delivered late (out of order) must not lift the suspension.
        service.handleUserRestored(restoredEvent(userId, NOW.minusSeconds(300)));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
    }

    @Test
    void duplicateModerationEventsAreIdempotent() {
        AuthResult session = registerVerifiedAndLogin("user@example.com");
        UUID userId = session.user().id();
        UserSuspendedEvent suspend = suspendedEvent(userId, NOW.minusSeconds(120));

        service.handleUserSuspended(suspend);
        service.handleUserRestored(restoredEvent(userId, NOW));
        service.handleUserSuspended(suspend); // redelivery of the old suspend: inbox no-op

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void aRestoreOfAnotherDecisionLeavesTheSuspensionInPlace() {
        UUID userId = registerVerifiedAndLogin("user@example.com").user().id();
        service.handleUserSuspended(suspendedEvent(userId, CASE_A, NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, CASE_B, NOW));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);
    }

    @Test
    void aRestoreOfTheDecisionBehindTheSuspensionLiftsIt() {
        UUID userId = registerVerifiedAndLogin("user@example.com").user().id();
        service.handleUserSuspended(suspendedEvent(userId, CASE_A, NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, CASE_A, NOW));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void aRestoreNamingNoDecisionAlwaysLiftsTheSuspension() {
        UUID userId = registerVerifiedAndLogin("user@example.com").user().id();
        service.handleUserSuspended(suspendedEvent(userId, CASE_A, NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, new UUID(0L, 0L), NOW));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void theLatestSuspensionDecidesWhichRestoreLiftsIt() {
        UUID userId = registerVerifiedAndLogin("user@example.com").user().id();
        service.handleUserSuspended(suspendedEvent(userId, CASE_A, NOW.minusSeconds(120)));
        service.handleUserSuspended(suspendedEvent(userId, CASE_B, NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, CASE_A, NOW.minusSeconds(30)));
        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.SUSPENDED);

        service.handleUserRestored(restoredEvent(userId, CASE_B, NOW));
        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void aRestoreAfterASuspensionThatNamedNoDecisionLiftsIt() {
        UUID userId = registerVerifiedAndLogin("user@example.com").user().id();
        service.handleUserSuspended(suspendedEvent(userId, new UUID(0L, 0L), NOW.minusSeconds(60)));

        service.handleUserRestored(restoredEvent(userId, CASE_B, NOW));

        assertThat(authUsers.findById(userId).orElseThrow().status()).isEqualTo(AuthUserStatus.ACTIVE);
    }

    @Test
    void moderationEventForUnknownUserIsIgnoredButMarkedProcessed() {
        UserSuspendedEvent suspend = suspendedEvent(UUID.randomUUID(), NOW);

        service.handleUserSuspended(suspend); // must not throw

        assertThat(inbox.claimed).contains(suspend.eventId());
    }

    private static UserSuspendedEvent suspendedEvent(UUID userId, Instant occurredAt) {
        return suspendedEvent(userId, CASE_A, occurredAt);
    }

    private static UserSuspendedEvent suspendedEvent(UUID userId, UUID caseId, Instant occurredAt) {
        return new UserSuspendedEvent(UUID.randomUUID(), caseId, userId, UUID.randomUUID(), occurredAt, null);
    }

    /** A restore of the decision {@link #suspendedEvent(UUID, Instant)} names. */
    private static UserRestoredEvent restoredEvent(UUID userId, Instant occurredAt) {
        return restoredEvent(userId, CASE_A, occurredAt);
    }

    private static UserRestoredEvent restoredEvent(UUID userId, UUID caseId, Instant occurredAt) {
        return new UserRestoredEvent(UUID.randomUUID(), caseId, userId, UUID.randomUUID(), occurredAt);
    }

    private UUID familyOf(String rawRefreshToken) {
        return refreshTokens.findByTokenHash(refreshTokenHasher.hash(rawRefreshToken)).orElseThrow().tokenFamilyId();
    }

    private RefreshToken tokenOf(AuthResult session) {
        return refreshTokens.findByTokenHash(refreshTokenHasher.hash(session.refreshToken())).orElseThrow();
    }

    private void registerVerified(String email) {
        service.register(new RegisterCommand(email, VALID_PASSWORD));
        service.verifyEmail(new VerifyEmailCommand(emailVerificationSender.tokenFor(email)));
    }

    private AuthResult registerVerifiedAndLogin(String email) {
        registerVerified(email);
        return service.login(new LoginCommand(email, VALID_PASSWORD, CLIENT));
    }

    // --- Fakes -----------------------------------------------------------

    private static final class FakeAuthUserRepository implements AuthUserRepository {
        private final Map<UUID, AuthUser> byId = new HashMap<>();
        /** Where a test records row locks (N5); null records nothing. */
        private List<String> lockLog;
        /** How many of the next row locks by address end as a deadlock victim would (#994 review N5). */
        private int deadlocksLeft;

        @Override
        public Map<UUID, String> findEmails(Collection<UUID> ids) {
            return byId.values().stream().filter(u -> ids.contains(u.id()))
                    .collect(Collectors.toMap(AuthUser::id, AuthUser::email));
        }

        @Override
        public Optional<AuthUser> findByIdForUpdate(UUID id) {
            if (lockLog != null) {
                lockLog.add("user");
            }
            return findById(id);
        }

        @Override
        public Optional<AuthUser> findByEmailForUpdate(String email) {
            if (lockLog != null) {
                lockLog.add("user");
            }
            if (deadlocksLeft > 0) {
                deadlocksLeft--;
                throw new org.springframework.dao.CannotAcquireLockException("deadlock detected");
            }
            return findByEmail(email);
        }

        @Override
        public AuthUser save(AuthUser user) {
            byId.put(user.id(), user);
            return user;
        }

        @Override
        public Optional<AuthUser> findById(UUID id) {
            return Optional.ofNullable(byId.get(id));
        }

        @Override
        public Optional<AuthUser> findByEmail(String email) {
            return byId.values().stream().filter(u -> u.email().equals(email)).findFirst();
        }

        @Override
        public Optional<AuthUser> findByEmailVerificationTokenHash(String tokenHash) {
            return byId.values().stream()
                    .filter(u -> tokenHash.equals(u.emailVerificationTokenHash()))
                    .findFirst();
        }

        @Override
        public boolean existsByEmail(String email) {
            return byId.values().stream().anyMatch(u -> u.email().equals(email));
        }

        @Override
        public com.parkio.auth.application.result.PageResult<AuthUser> search(
                com.parkio.auth.application.admin.AdminUserSearchQuery query) {
            List<AuthUser> all = new ArrayList<>(byId.values());
            int from = Math.min(query.page() * query.size(), all.size());
            int to = Math.min(from + query.size(), all.size());
            List<AuthUser> slice = all.subList(from, to);
            int pages = query.size() == 0 ? 0 : (int) Math.ceil((double) all.size() / query.size());
            return new com.parkio.auth.application.result.PageResult<>(slice, query.page(), query.size(), all.size(), pages);
        }

        @Override
        public long count() {
            return byId.size();
        }

        @Override
        public long countByStatus(AuthUserStatus status) {
            return byId.values().stream().filter(u -> u.status() == status).count();
        }

        @Override
        public long countVerified() {
            return byId.values().stream()
                    .filter(u -> u.emailVerified() && !u.status().isErasureLocked()).count();
        }

        @Override
        public long countUnverified() {
            return byId.values().stream()
                    .filter(u -> !u.emailVerified() && !u.status().isErasureLocked()).count();
        }

        @Override
        public long countCreatedSince(Instant since) {
            return byId.values().stream().filter(u -> !u.createdAt().isBefore(since)).count();
        }

        @Override
        public long countByRole(RoleName roleName) {
            return byId.values().stream().filter(u -> u.hasRole(roleName)).count();
        }

        @Override
        public long countUndeletedByRole(RoleName roleName) {
            return byId.values().stream().filter(u -> u.hasRole(roleName) && !u.status().isErasureLocked()).count();
        }

        @Override
        public long countByRoleAndStatus(RoleName roleName, AuthUserStatus status) {
            return byId.values().stream().filter(u -> u.hasRole(roleName) && u.status() == status).count();
        }

        @Override
        public boolean applyPreferredLocale(UUID userId, com.parkio.auth.domain.EmailLocale locale,
                                            Instant occurredAt) {
            return false;
        }
    }

    private static final class FakeRefreshTokenRepository implements RefreshTokenRepository {
        private final Map<String, RefreshToken> byHash = new HashMap<>();
        private final Set<UUID> replayed = new HashSet<>();

        @Override
        public Map<UUID, Long> countActiveForUsers(Collection<UUID> userIds, Instant now) {
            return byHash.values().stream().filter(t -> userIds.contains(t.userId()) && t.isActive(now))
                    .collect(Collectors.groupingBy(RefreshToken::userId, Collectors.counting()));
        }

        @Override
        public boolean claimSuccessorReplay(UUID parentId, UUID successorId, Instant rotatedNoEarlierThan,
                                            Instant now) {
            RefreshToken parent = byHash.values().stream().filter(t -> t.id().equals(parentId)).findFirst()
                    .orElse(null);
            boolean successorUnused = byHash.values().stream().anyMatch(t -> t.id().equals(successorId)
                    && parentId.equals(t.parentTokenId()) && t.isActive(now));
            if (parent == null || replayed.contains(parentId) || !parent.isRevoked()
                    || parent.revokedReason() != RefreshTokenRevocationReason.ROTATED
                    || parent.revokedAt().isBefore(rotatedNoEarlierThan) || !successorUnused) {
                return false;
            }
            return replayed.add(parentId);
        }

        @Override
        public RefreshToken save(RefreshToken token) {
            byHash.put(token.tokenHash(), token);
            return token;
        }

        @Override
        public Optional<RefreshToken> findByTokenHash(String tokenHash) {
            return Optional.ofNullable(byHash.get(tokenHash));
        }

        @Override
        public int revokeActiveFamily(
                UUID tokenFamilyId,
                RefreshTokenRevocationReason reason,
                Instant revokedAt) {
            int revoked = 0;
            for (RefreshToken token : byHash.values()) {
                if (token.tokenFamilyId().equals(tokenFamilyId) && !token.isRevoked()) {
                    token.revoke(reason, revokedAt);
                    revoked++;
                }
            }
            return revoked;
        }

        @Override
        public int revokeAllActiveForUser(
                UUID userId,
                RefreshTokenRevocationReason reason,
                Instant revokedAt) {
            int revoked = 0;
            for (RefreshToken token : byHash.values()) {
                if (token.userId().equals(userId) && !token.isRevoked()) {
                    token.revoke(reason, revokedAt);
                    revoked++;
                }
            }
            return revoked;
        }

        @Override
        public List<RefreshToken> findActiveSessionsForUser(UUID userId, Instant now) {
            return byHash.values().stream()
                    .filter(t -> t.userId().equals(userId) && t.isActive(now))
                    .toList();
        }

        @Override
        public long countActiveForUser(UUID userId, Instant now) {
            return findActiveSessionsForUser(userId, now).size();
        }

        @Override
        public long countAllActive(Instant now) {
            return byHash.values().stream().filter(t -> t.isActive(now)).count();
        }

        @Override
        public long countReuseDetected() {
            return byHash.values().stream().filter(RefreshToken::isReusedDetected).count();
        }

        @Override
        public Optional<RefreshToken> findByIdAndUserId(UUID sessionId, UUID userId) {
            return byHash.values().stream()
                    .filter(t -> t.id().equals(sessionId) && t.userId().equals(userId))
                    .findFirst();
        }
    }

    private static final class FakePasswordResetRepository implements PasswordResetRepository {
        private final Map<String, PasswordResetToken> byHash = new HashMap<>();
        private RuntimeException failure;

        @Override
        public PasswordResetToken save(PasswordResetToken token) {
            byHash.put(token.tokenHash(), token);
            return token;
        }

        @Override
        public Optional<PasswordResetToken> findByTokenHash(String tokenHash) {
            if (failure != null) {
                throw failure;
            }
            // A copy, as from the database: a change counts only once it is saved.
            return Optional.ofNullable(byHash.get(tokenHash)).map(token -> new PasswordResetToken(token.id(),
                    token.userId(), token.tokenHash(), token.expiresAt(), token.consumedAt(), token.createdAt(),
                    token.version()));
        }

        @Override
        public int consumeActiveForUser(UUID userId, Instant consumedAt) {
            int consumed = 0;
            for (PasswordResetToken token : byHash.values()) {
                if (token.userId().equals(userId) && token.isActive(consumedAt)) {
                    token.consume(consumedAt);
                    consumed++;
                }
            }
            return consumed;
        }

        @Override
        public boolean hasActiveForUser(UUID userId, Instant now) {
            return byHash.values().stream().anyMatch(token -> token.userId().equals(userId) && token.isActive(now));
        }

        private final Map<String, Integer> unchangedAnswers = new HashMap<>();

        @Override
        public synchronized boolean recordUnchangedPasswordAnswer(String tokenHash, int maxAnswers, Instant now) {
            PasswordResetToken token = byHash.get(tokenHash);
            int answered = unchangedAnswers.getOrDefault(tokenHash, 0);
            if (token == null || !token.isActive(now) || answered >= maxAnswers) {
                return false;
            }
            unchangedAnswers.put(tokenHash, answered + 1);
            if (answered + 1 >= maxAnswers) {
                token.consume(now);
            }
            return true;
        }
    }

    /** Records which session each access token names; appeal tokens apart. */
    private static final class FakeAccessTokenIssuer implements AccessTokenIssuer {
        private final List<UUID> sessions = new ArrayList<>();
        private final List<UUID> appealSessions = new ArrayList<>();

        @Override
        public IssuedAccessToken issue(AuthUser user, UUID sessionId) {
            sessions.add(sessionId);
            return new IssuedAccessToken("access-" + user.id(), NOW.plusSeconds(900));
        }

        @Override
        public IssuedAccessToken issueAppeal(AuthUser user) {
            appealSessions.add(user.id());
            return new IssuedAccessToken("appeal-" + user.id(), NOW.plusSeconds(900));
        }
    }

    private static final class FakeOutboxEventAppender implements OutboxEventAppender {
        private final List<UserRegisteredEvent> events = new ArrayList<>();
        private final List<com.parkio.auth.domain.event.UserRegistrationRestartedEvent> restarted = new ArrayList<>();
        private final List<com.parkio.auth.application.event.UserSuspendedEvent> suspended = new ArrayList<>();
        private final List<com.parkio.auth.application.event.UserRestoredEvent> restored = new ArrayList<>();
        private final List<UserSessionsRevokedEvent> sessionsRevoked = new ArrayList<>();

        @Override
        public void append(UserRegisteredEvent event) {
            events.add(event);
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserRegistrationRestartedEvent event) {
            restarted.add(event);
        }

        @Override
        public void append(com.parkio.auth.application.event.UserSuspendedEvent event) {
            suspended.add(event);
        }

        @Override
        public void append(com.parkio.auth.application.event.UserRestoredEvent event) {
            restored.add(event);
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserErasureRequestedEvent event) {
        }

        @Override
        public void append(com.parkio.auth.domain.event.UserErasureRestoreReplayRequestedEvent event) {
        }

        @Override
        public void append(UserSessionsRevokedEvent event) {
            sessionsRevoked.add(event);
        }

        @Override
        public int forgetRegistrationDetails(java.util.UUID userId, String tombstoneEmail) {
            return 0;
        }
    }

    private static final class FakeInboxEventRepository implements InboxEventRepository {
        private final java.util.Set<UUID> claimed = java.util.concurrent.ConcurrentHashMap.newKeySet();

        @Override
        public boolean tryClaim(UUID eventId, String eventType, Instant processedAt) {
            return claimed.add(eventId);
        }
    }

    private static final class FakePasswordHasher implements PasswordHasher {
        private final List<String> comparedWithoutAccount = new ArrayList<>();
        /** Comparisons with a stored hash; with {@link #comparedWithoutAccount}, every BCrypt comparison. */
        private int matchesCalls;

        int comparisons() {
            return matchesCalls + comparedWithoutAccount.size();
        }

        @Override
        public String hash(String rawPassword) {
            return "hashed:" + rawPassword;
        }

        @Override
        public boolean matches(String rawPassword, String passwordHash) {
            matchesCalls++;
            return passwordHash.equals(hash(rawPassword));
        }

        @Override
        public void compareWithoutAccount(String rawPassword) {
            comparedWithoutAccount.add(rawPassword);
        }
    }

    private static final class FakeRefreshTokenHasher implements RefreshTokenHasher {
        @Override
        public String hash(String rawToken) {
            return "rh:" + rawToken;
        }
    }

    /** Every address may be mailed unless {@link #blocked} names it (the registration cooldown is running). */
    private static final class FakeRegistrationMailLimiter implements RegistrationMailLimiter {
        private final java.util.Set<String> blocked = new java.util.HashSet<>();
        private final Map<String, Integer> asked = new HashMap<>();
        private final java.util.Set<String> running = new java.util.HashSet<>();
        /** The real rule: a second mail to an address waits until the first one's hour is over or given back. */
        private boolean oneMailAnHour;
        private RuntimeException failure;

        @Override
        public boolean tryAcquire(String normalizedEmail) {
            asked.merge(normalizedEmail, 1, Integer::sum);
            if (failure != null) {
                throw failure;
            }
            return !blocked.contains(normalizedEmail) && (!oneMailAnHour || running.add(normalizedEmail));
        }

        @Override
        public void release(String normalizedEmail) {
            running.remove(normalizedEmail);
        }
    }

    /** Room for every mail until {@link #spent}; {@link #counted} holds the mails that were not given back. */
    private static final class FakeMailBudget implements MailBudget {
        private static final Duration WAIT = Duration.ofHours(3);
        private final List<String> counted = new ArrayList<>();
        /** What each mail was to the limits, in the order in which they were asked. */
        private final List<Mail> asked = new ArrayList<>();
        private final List<Asker> askers = new ArrayList<>();
        private boolean spent;
        private boolean spentForTheAddress;
        private Duration untilNextMail = Duration.ZERO;

        @Override
        public Place take(String normalizedEmail, Mail mail, Asker asker) {
            asked.add(mail);
            askers.add(asker);
            if (spent || spentForTheAddress && mail != Mail.ONLY_LINK) {
                throw new MailBudgetSpentException(WAIT);
            }
            counted.add(normalizedEmail);
            return new Place(untilNextMail, () -> counted.remove(normalizedEmail));
        }
    }

    private static final class FakeAccountExistsNoticeSender
            implements com.parkio.auth.application.port.AccountExistsNoticeSender {
        private final List<String> sent = new ArrayList<>();
        private final Map<String, EmailLocale> locales = new HashMap<>();

        @Override
        public void sendAccountExistsNotice(String email, EmailLocale locale) {
            sent.add(email);
            locales.put(email, locale);
        }

        int sendCount(String email) {
            return (int) sent.stream().filter(email::equals).count();
        }
    }

    private static final class FakeEmailVerificationSender implements EmailVerificationSender {
        private final Map<String, String> tokens = new HashMap<>();
        private final Map<String, EmailLocale> locales = new HashMap<>();
        private final Map<String, Integer> sendCounts = new HashMap<>();
        private RuntimeException failure;

        @Override
        public void sendVerificationLink(String email, String rawToken, EmailLocale locale) {
            if (failure != null) {
                throw failure;
            }
            tokens.put(email, rawToken);
            locales.put(email, locale);
            sendCounts.merge(email, 1, Integer::sum);
        }

        String tokenFor(String email) {
            return tokens.get(email);
        }

        EmailLocale localeFor(String email) {
            return locales.get(email);
        }

        int sendCount(String email) {
            return sendCounts.getOrDefault(email, 0);
        }
    }

    private static final class FakePasswordResetEmailSender implements PasswordResetEmailSender {
        private final Map<String, String> tokens = new HashMap<>();
        /** D-D3 amendment: "finish your registration: choose a password" mails (reset links). */
        private final Map<String, String> finishTokens = new HashMap<>();

        @Override
        public void sendFinishRegistrationLink(String email, String rawToken, EmailLocale locale) {
            if (failure != null) {
                throw failure;
            }
            finishTokens.put(email, rawToken);
            locales.put(email, locale);
        }

        String finishTokenFor(String email) {
            return finishTokens.get(email);
        }

        /** The life of the link as the last mail for now names it. */
        private final Map<String, Duration> namedLives = new HashMap<>();

        @Override
        public void sendLastLinkForNow(String email, String rawToken, EmailLocale locale, boolean finishRegistration,
                                       Duration validFor) {
            PasswordResetEmailSender.super.sendLastLinkForNow(email, rawToken, locale, finishRegistration, validFor);
            namedLives.put(email, validFor);
        }

        private final Map<String, EmailLocale> locales = new HashMap<>();
        private RuntimeException failure;

        @Override
        public void sendResetLink(String email, String rawToken, EmailLocale locale) {
            if (failure != null) {
                throw failure;
            }
            tokens.put(email, rawToken);
            locales.put(email, locale);
        }

        String tokenFor(String email) {
            return tokens.get(email);
        }

        EmailLocale localeFor(String email) {
            return locales.get(email);
        }

        List<String> sentEmails() {
            return new ArrayList<>(tokens.keySet());
        }
    }

    private static final class FakeVerificationResendLimiter implements VerificationResendLimiter {
        private final Map<String, Boolean> allowed = new HashMap<>();
        private final List<String> released = new ArrayList<>();
        private RuntimeException failure;

        @Override
        public boolean tryAcquire(String normalizedEmail) {
            if (failure != null) {
                throw failure;
            }
            return allowed.getOrDefault(normalizedEmail, true);
        }

        @Override
        public Duration retryAfter(String normalizedEmail) {
            return allowed.getOrDefault(normalizedEmail, true) ? Duration.ZERO : Duration.ofSeconds(60);
        }

        @Override
        public void release(String normalizedEmail) {
            released.add(normalizedEmail);
        }

        void allow(String email) {
            allowed.put(email, true);
        }

        void deny(String email) {
            allowed.put(email, false);
        }
    }

    private static final class FakePasswordResetLimiter implements PasswordResetLimiter {
        private final List<String> released = new ArrayList<>();
        private RuntimeException failure;

        @Override
        public boolean tryAcquire(String normalizedEmail) {
            if (failure != null) {
                throw failure;
            }
            return true;
        }

        @Override
        public void release(String normalizedEmail) {
            released.add(normalizedEmail);
        }
    }

    /** Runs each callback at once; can fail after it, as a commit that does not go through would. */
    private static final class FakeTransactions implements TransactionOperations {
        private boolean failCommits;

        @Override
        public <T> T execute(TransactionCallback<T> action) {
            T result = action.doInTransaction(new SimpleTransactionStatus());
            if (failCommits) {
                throw new IllegalStateException("commit failed");
            }
            return result;
        }
    }

    private static final class MutableClock extends Clock {
        private Instant instant;

        private MutableClock(Instant instant) {
            this.instant = instant;
        }

        void advance(Duration duration) {
            this.instant = instant.plus(duration);
        }

        @Override
        public ZoneId getZone() {
            return ZoneOffset.UTC;
        }

        @Override
        public Clock withZone(ZoneId zone) {
            return this;
        }

        @Override
        public Instant instant() {
            return instant;
        }
    }

    private static final class FakeSecureTokenGenerator implements SecureTokenGenerator {
        private final AtomicInteger counter = new AtomicInteger();

        @Override
        public String generate() {
            return "refresh-token-" + counter.incrementAndGet();
        }
    }
}
