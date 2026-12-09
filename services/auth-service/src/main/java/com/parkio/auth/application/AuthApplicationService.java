package com.parkio.auth.application;

import com.parkio.auth.application.command.ChangePasswordCommand;
import com.parkio.auth.application.command.ForgotPasswordCommand;
import com.parkio.auth.application.command.LoginCommand;
import com.parkio.auth.application.command.LogoutCommand;
import com.parkio.auth.application.command.RefreshTokenCommand;
import com.parkio.auth.application.command.ResendVerificationCommand;
import com.parkio.auth.application.command.ResetPasswordCommand;
import com.parkio.auth.application.command.RegisterCommand;
import com.parkio.auth.application.command.VerifyEmailCommand;
import com.parkio.auth.application.event.PreferredLocaleChangedEvent;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.AccessTokenIssuer;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.EmailDeliveryFailure;
import com.parkio.auth.application.port.EmailVerificationSender;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.PasswordResetEmailSender;
import com.parkio.auth.application.port.PasswordResetRepository;
import com.parkio.auth.application.port.RefreshTokenHasher;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.port.RefreshTokenSuccessors;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.application.port.SecureTokenGenerator;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.application.result.IssuedAccessToken;
import com.parkio.auth.application.result.RegisterResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.PasswordResetToken;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionOperations;

/**
 * Authentication use cases: register, login, refresh, logout and current-user
 * lookup. Depends only on domain types and application ports; framework
 * concerns (JWT, BCrypt, JPA) sit behind the ports in infrastructure.
 *
 * <p>Methods that change state run in a single transaction so that, on
 * registration, the {@code auth_users}/{@code refresh_tokens} writes and the
 * {@code outbox_events} insert commit atomically (ai-context/06).
 *
 * <p>Use cases that hash a password, wait on the login throttle or call the e-mail provider are not
 * transactional as a whole: they open short transactions around their database work only, so no pooled
 * connection is held during the slow part.
 */
@Service
@Transactional
public class AuthApplicationService {

    private static final Logger log = LoggerFactory.getLogger(AuthApplicationService.class);
    private static final Duration MAX_REFRESH_REUSE_GRACE = Duration.ofSeconds(60);

    private final AuthUserRepository authUsers;
    private final RoleRepository roles;
    private final RefreshTokenRepository refreshTokens;
    private final PasswordResetRepository passwordResetTokens;
    private final OutboxEventAppender outbox;
    private final InboxEventRepository inbox;
    private final PasswordHasher passwordHasher;
    private final AccessTokenIssuer accessTokenIssuer;
    private final RefreshTokenHasher refreshTokenHasher;
    private final SecureTokenGenerator tokenGenerator;
    private final RefreshTokenSuccessors successors;
    private final LoginFailureTracker loginFailures;
    private final VerificationResendLimiter verificationResendLimiter;
    private final PasswordResetLimiter passwordResetLimiter;
    private final EmailVerificationSender emailVerificationSender;
    private final PasswordResetEmailSender passwordResetEmailSender;
    private final PasswordPolicy passwordPolicy;
    private final RegistrationGateService registrationGate;
    private final Clock clock;
    private final TransactionOperations transactions;
    private final Duration refreshTokenTtl;
    private final Duration refreshAbsoluteTtl;
    private final Duration emailVerificationTtl;
    private final Duration passwordResetTtl;
    private final Duration refreshReuseGrace;
    private final Counter graceReplays;

    public AuthApplicationService(AuthUserRepository authUsers,
                                  RoleRepository roles,
                                  RefreshTokenRepository refreshTokens,
                                  PasswordResetRepository passwordResetTokens,
                                  OutboxEventAppender outbox,
                                  InboxEventRepository inbox,
                                  PasswordHasher passwordHasher,
                                  AccessTokenIssuer accessTokenIssuer,
                                  RefreshTokenHasher refreshTokenHasher,
                                  SecureTokenGenerator tokenGenerator,
                                  LoginFailureTracker loginFailures,
                                  VerificationResendLimiter verificationResendLimiter,
                                  PasswordResetLimiter passwordResetLimiter,
                                  EmailVerificationSender emailVerificationSender,
                                  PasswordResetEmailSender passwordResetEmailSender,
                                  PasswordPolicy passwordPolicy,
                                  RegistrationGateService registrationGate,
                                  Clock clock,
                                  TransactionOperations transactions,
                                  @Value("${parkio.security.jwt.refresh-token-ttl}") Duration refreshTokenTtl,
                                  @Value("${parkio.security.jwt.refresh-absolute-ttl:P90D}")
                                          Duration refreshAbsoluteTtl,
                                  @Value("${parkio.security.email-verification.token-ttl:PT24H}")
                                          Duration emailVerificationTtl,
                                  @Value("${parkio.security.password-reset.token-ttl:PT1H}")
                                          Duration passwordResetTtl,
                                  RefreshTokenSuccessors successors,
                                  @Value("${parkio.security.jwt.refresh-reuse-grace:PT10S}")
                                          Duration refreshReuseGrace,
                                  MeterRegistry meterRegistry) {
        this.authUsers = authUsers;
        this.roles = roles;
        this.refreshTokens = refreshTokens;
        this.passwordResetTokens = passwordResetTokens;
        this.outbox = outbox;
        this.inbox = inbox;
        this.passwordHasher = passwordHasher;
        this.accessTokenIssuer = accessTokenIssuer;
        this.refreshTokenHasher = refreshTokenHasher;
        this.tokenGenerator = tokenGenerator;
        this.loginFailures = loginFailures;
        this.verificationResendLimiter = verificationResendLimiter;
        this.passwordResetLimiter = passwordResetLimiter;
        this.emailVerificationSender = emailVerificationSender;
        this.passwordResetEmailSender = passwordResetEmailSender;
        this.passwordPolicy = passwordPolicy;
        this.registrationGate = registrationGate;
        this.clock = clock;
        this.transactions = transactions;
        this.refreshTokenTtl = refreshTokenTtl;
        this.refreshAbsoluteTtl = refreshAbsoluteTtl;
        this.emailVerificationTtl = emailVerificationTtl;
        this.passwordResetTtl = passwordResetTtl;
        this.successors = successors;
        if (refreshReuseGrace.isNegative() || refreshReuseGrace.compareTo(MAX_REFRESH_REUSE_GRACE) > 0) {
            // Every second of the window is a second in which a stolen rotated token is not seen as reuse.
            throw new IllegalStateException("parkio.security.jwt.refresh-reuse-grace must be between PT0S and "
                    + MAX_REFRESH_REUSE_GRACE);
        }
        this.refreshReuseGrace = refreshReuseGrace;
        this.graceReplays = Counter.builder("auth.refresh.grace.replay")
                .description("Rotated refresh tokens answered once with their unused successor (grace window)")
                .register(meterRegistry);
    }

    /**
     * The password is hashed before the transaction opens, and the verification e-mail goes out once the
     * account has committed, so its link always belongs to a stored account. A failed delivery does not
     * undo the registration: the account exists and the link can be requested again.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public RegisterResult register(RegisterCommand command) {
        String email = AuthUser.normalizeEmail(command.email());
        passwordPolicy.validate(command.rawPassword());
        registrationGate.assertRegistrationAllowed(email, command.inviteToken());
        String passwordHash = passwordHasher.hash(command.rawPassword());
        NewAccount account;
        try {
            account = transactions.execute(status -> createAccount(email, command, passwordHash));
        } catch (DataIntegrityViolationException ex) {
            // Two registrations of one address passed the check together; the unique index refused this one.
            if (Boolean.TRUE.equals(transactions.execute(status -> authUsers.existsByEmail(email)))) {
                throw new AuthException(AuthErrorCode.EMAIL_ALREADY_EXISTS);
            }
            throw ex;
        }
        AuthUser saved = account.user();
        try {
            emailVerificationSender.sendVerificationLink(
                    saved.email(), account.rawVerificationToken(), saved.preferredLocale());
        } catch (RuntimeException ex) {
            log.warn("Verification e-mail not sent after registration, it can be requested again; userId={}, cause={}",
                    saved.id(), ex.getClass().getSimpleName());
        }
        return new RegisterResult(saved, account.verificationExpiresAt());
    }

    private record NewAccount(AuthUser user, String rawVerificationToken, Instant verificationExpiresAt) {
    }

    private NewAccount createAccount(String email, RegisterCommand command, String passwordHash) {
        // In INVITE mode the invite is checked before the e-mail (CL-F14.1): only a valid
        // invite holder may learn that an address is registered. A later rejection rolls
        // this transaction back, so the invite is not used up by a failed registration.
        registrationGate.consumeInviteIfRequired(email, command.inviteToken());

        if (authUsers.existsByEmail(email)) {
            throw new AuthException(AuthErrorCode.EMAIL_ALREADY_EXISTS);
        }

        Role userRole = roles.findByName(RoleName.USER)
                .orElseThrow(() -> new IllegalStateException("USER role is not seeded"));

        Instant now = clock.instant();
        String rawVerificationToken = tokenGenerator.generate();
        Instant verificationExpiresAt = now.plus(emailVerificationTtl);
        AuthUser user = AuthUser.register(
                email,
                passwordHash,
                refreshTokenHasher.hash(rawVerificationToken),
                verificationExpiresAt,
                now,
                command.locale(),
                Set.of(userRole),
                now);
        AuthUser saved = authUsers.save(user);

        outbox.append(UserRegisteredEvent.of(saved.id(), saved.email(), saved.preferredLocale(), now));
        return new NewAccount(saved, rawVerificationToken, verificationExpiresAt);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AuthResult login(LoginCommand command) {
        String email = AuthUser.normalizeEmail(command.email());
        String clientKey = command.clientKey() == null || command.clientKey().isBlank()
                ? LoginFailureTracker.UNKNOWN_CLIENT
                : command.clientKey();
        Instant now = clock.instant();
        // Claims the running waits before the password is checked, so concurrent attempts get one evaluation per wait.
        Duration wait = loginFailures.admit(email, clientKey, now);
        if (!wait.isZero()) {
            log.warn("Login throttled; emailHash={}, clientHash={}, retryAfterSeconds={}",
                    Integer.toHexString(email.hashCode()), Integer.toHexString(clientKey.hashCode()),
                    wait.toSeconds());
            throw new LoginLockedException();
        }

        AuthUser user = transactions.execute(status -> authUsers.findByEmail(email).orElse(null));
        boolean passwordMatches;
        if (user == null) {
            // As costly as a wrong password for a real account, so the time does not tell an
            // unknown e-mail apart (CL-F14.2).
            passwordHasher.compareWithoutAccount(command.rawPassword());
            passwordMatches = false;
        } else {
            passwordMatches = passwordHasher.matches(command.rawPassword(), user.passwordHash());
        }
        if (!passwordMatches) {
            LoginFailureTracker.LoginFailureOutcome outcome = loginFailures.recordFailure(email, clientKey, now);
            if (outcome.throttled()) {
                log.warn(
                        "Login throttle applied; emailHash={}, clientHash={}, pairFailures={}, accountFailures={}, retryAt={}",
                        Integer.toHexString(email.hashCode()),
                        Integer.toHexString(clientKey.hashCode()),
                        outcome.pairFailures(),
                        outcome.accountFailures(),
                        outcome.retryAt());
                throw new LoginLockedException();
            }
            throw new AuthException(AuthErrorCode.INVALID_CREDENTIALS);
        }
        user.ensureCanAuthenticate();
        loginFailures.clearAfterSuccess(email, clientKey);

        return transactions.execute(status -> issueTokens(lockForNewSession(user), null, null));
    }

    /**
     * Locks the account row for the session a login is about to start. Whatever ends every session of an
     * account takes the same lock, so it either committed first, which is noticed here and refuses the login,
     * or it waits for this transaction and revokes the new session with the others.
     */
    private AuthUser lockForNewSession(AuthUser verified) {
        AuthUser user = authUsers.findByIdForUpdate(verified.id())
                .orElseThrow(() -> new AuthException(AuthErrorCode.CONFLICT));
        user.ensureCanAuthenticate();
        if (!user.passwordHash().equals(verified.passwordHash()) || user.sessionEpoch() != verified.sessionEpoch()) {
            throw new AuthException(AuthErrorCode.CONFLICT);
        }
        return user;
    }

    public AuthUser verifyEmail(VerifyEmailCommand command) {
        String tokenHash = refreshTokenHasher.hash(command.rawToken());
        AuthUser user = authUsers.findByEmailVerificationTokenHash(tokenHash)
                .orElseThrow(() -> new AuthException(AuthErrorCode.INVALID_VERIFICATION_TOKEN));

        Instant now = clock.instant();
        // Verification clears the token, so a verified account matches only through a link
        // stored before that: it is spent like any used link and returns no account (CL-F35).
        if (user.emailVerified() || user.emailVerificationTokenExpired(now)) {
            throw new AuthException(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        }
        user.verifyEmail(now);
        return authUsers.save(user);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void resendVerification(ResendVerificationCommand command) {
        String email = AuthUser.normalizeEmail(command.email());
        if (!verificationResendLimiter.tryAcquire(email)) {
            log.info("Email verification resend suppressed by cooldown; emailHash={}",
                    Integer.toHexString(email.hashCode()));
            return;
        }
        releasingWhenRefused(() -> verificationResendLimiter.release(email), () -> transactions
                .execute(status -> authUsers.findByEmail(email).filter(AuthApplicationService::awaitsVerification))
                .ifPresent(this::sendThenStoreVerificationToken));
    }

    /**
     * Runs work for which a request cooldown was taken. The cooldown is given back only when the mail provider
     * answered that it did not take the message: nothing went out, and the next request must not be dropped.
     * After any other failure the message may have been delivered, so the cooldown stays, or repeated requests
     * could each send one. A failing release never hides the first failure.
     */
    private static void releasingWhenRefused(Runnable release, Runnable work) {
        try {
            work.run();
        } catch (RuntimeException ex) {
            if (ex instanceof EmailDeliveryFailure failure && failure.refusedByProvider()) {
                try {
                    release.run();
                } catch (RuntimeException releaseFailure) {
                    ex.addSuppressed(releaseFailure);
                }
            }
            throw ex;
        }
    }

    /** Erasure clears emailVerified; the lock keeps a link off an account being erased or its tombstone. */
    private static boolean awaitsVerification(AuthUser user) {
        return !user.emailVerified() && !user.status().isErasureLocked();
    }

    /**
     * Admin-triggered resend for a known user. Throws when already verified; still
     * respects the per-email cooldown. Uses the locale stored at registration.
     */
    public void resendVerificationForUser(AuthUser user) {
        if (user.emailVerified()) {
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "User is already verified.");
        }
        if (!verificationResendLimiter.tryAcquire(user.email())) {
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "Verification resend is on cooldown.");
        }
        releasingWhenRefused(
                () -> verificationResendLimiter.release(user.email()), () -> sendThenStoreVerificationToken(user));
    }

    /**
     * The link is sent first and stored once the provider has taken it, with no connection held during the
     * call. A failed delivery therefore leaves the previous link valid, as when both ran in one transaction.
     */
    private void sendThenStoreVerificationToken(AuthUser user) {
        Instant now = clock.instant();
        String rawVerificationToken = tokenGenerator.generate();
        Instant expiresAt = now.plus(emailVerificationTtl);
        emailVerificationSender.sendVerificationLink(user.email(), rawVerificationToken, user.preferredLocale());
        transactions.executeWithoutResult(status -> authUsers.findById(user.id())
                .filter(AuthApplicationService::awaitsVerification)
                .ifPresent(current -> {
                    current.issueEmailVerificationToken(
                            refreshTokenHasher.hash(rawVerificationToken), expiresAt, now);
                    authUsers.save(current);
                }));
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void forgotPassword(ForgotPasswordCommand command) {
        String email = AuthUser.normalizeEmail(command.email());
        if (!passwordResetLimiter.tryAcquire(email)) {
            log.info("Password reset request suppressed by cooldown; emailHash={}",
                    Integer.toHexString(email.hashCode()));
            return;
        }
        // Written in the account's language, like the verification link: the page asking may be anyone's.
        releasingWhenRefused(() -> passwordResetLimiter.release(email), () -> transactions
                .execute(status -> authUsers.findByEmail(email).filter(AuthApplicationService::mayResetPassword))
                .ifPresent(user -> sendThenStoreResetToken(user, user.preferredLocale())));
    }

    private static boolean mayResetPassword(AuthUser user) {
        return user.emailVerified() && user.status().canAuthenticate();
    }

    /** Sent first and stored afterwards, like the verification link: a failed delivery keeps the earlier link. */
    private void sendThenStoreResetToken(AuthUser user, EmailLocale locale) {
        Instant now = clock.instant();
        String rawResetToken = tokenGenerator.generate();
        passwordResetEmailSender.sendResetLink(user.email(), rawResetToken, locale);
        transactions.executeWithoutResult(status -> authUsers.findById(user.id())
                .filter(AuthApplicationService::mayResetPassword)
                .ifPresent(current -> {
                    passwordResetTokens.consumeActiveForUser(current.id(), now);
                    PasswordResetToken resetToken = PasswordResetToken.issue(
                            current.id(),
                            refreshTokenHasher.hash(rawResetToken),
                            now.plus(passwordResetTtl),
                            now);
                    passwordResetTokens.save(resetToken);
                }));
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void resetPassword(ResetPasswordCommand command) {
        passwordPolicy.validate(command.newPassword());
        String tokenHash = refreshTokenHasher.hash(command.rawToken());
        Instant now = clock.instant();
        // An unusable link is refused before any hashing; the write repeats the check under the account lock.
        UUID userId = transactions.execute(status -> usableResetToken(tokenHash, now).userId());
        String newPasswordHash = passwordHasher.hash(command.newPassword());
        AuthUser user = transactions.execute(status -> storeResetPassword(userId, tokenHash, newPasswordHash, now));
        // The account's owner proved control of the mailbox and chose a new password: every client's
        // pair is cleared and the resetting client becomes known, so the owner can log in from it at
        // once, also while a distributed attack keeps the account's unknown clients waiting (CL-F15 v2).
        String resettingClientKey = command.clientKey();
        loginThrottleAfterCommit(() -> loginFailures.clearAfterPasswordReset(user.email(), resettingClientKey),
                "counters not cleared after a password reset; they expire on their own", user.id());
    }

    private PasswordResetToken usableResetToken(String tokenHash, Instant now) {
        PasswordResetToken resetToken = passwordResetTokens.findByTokenHash(tokenHash)
                .orElseThrow(() -> new AuthException(AuthErrorCode.INVALID_RESET_TOKEN));
        if (!resetToken.isActive(now)) {
            throw new AuthException(AuthErrorCode.INVALID_RESET_TOKEN);
        }
        return resetToken;
    }

    private AuthUser storeResetPassword(UUID userId, String tokenHash, String newPasswordHash, Instant now) {
        AuthUser user = authUsers.findByIdForUpdate(userId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.INVALID_RESET_TOKEN));
        PasswordResetToken resetToken = usableResetToken(tokenHash, now);
        if (!user.emailVerified() || !user.status().canAuthenticate()) {
            throw new AuthException(AuthErrorCode.INVALID_RESET_TOKEN);
        }

        user.changePassword(newPasswordHash);
        long newEpoch = user.bumpSessionEpoch();
        authUsers.save(user);
        resetToken.consume(now);
        passwordResetTokens.save(resetToken);
        int revoked = refreshTokens.revokeAllActiveForUser(
                user.id(), RefreshTokenRevocationReason.PASSWORD_CHANGED, now);
        log.info("Password reset completed; userId={}, activeRefreshTokensRevoked={}, sessionEpoch={}",
                user.id(), revoked, newEpoch);
        return user;
    }

    /**
     * A login-throttle update that follows a committed change. Callers run it after their transaction has
     * ended, so no connection waits on the throttle store. Best effort: the store being unavailable must not
     * undo or fail a completed reset or refresh, and the throttle's entries expire on their own (CL-F15).
     */
    private void loginThrottleAfterCommit(Runnable update, String failureNote, UUID userId) {
        try {
            update.run();
        } catch (RuntimeException ex) {
            log.warn("Login throttle {}; userId={}", failureNote, userId);
        }
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void changePassword(ChangePasswordCommand command) {
        passwordPolicy.validate(command.newPassword());
        AuthUser user = transactions.execute(status -> authUsers.findById(command.userId())
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND)));
        user.ensureCanAuthenticate();
        // H-06: the current password is checked on the account's login-throttle budget, exactly like a login:
        // admission claims the running waits first, a wrong password counts for this (account, client) pair and
        // the account, and a throttled attempt is answered like a wrong password.
        String clientKey = command.clientKey() == null || command.clientKey().isBlank()
                ? LoginFailureTracker.UNKNOWN_CLIENT
                : command.clientKey();
        Instant now = clock.instant();
        Duration wait = loginFailures.admit(user.email(), clientKey, now);
        if (!wait.isZero()) {
            log.warn("Change-password throttled; userId={}, clientHash={}, retryAfterSeconds={}",
                    user.id(), Integer.toHexString(clientKey.hashCode()), wait.toSeconds());
            throw new LoginLockedException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
        }
        if (!passwordHasher.matches(command.currentPassword(), user.passwordHash())) {
            LoginFailureTracker.LoginFailureOutcome outcome = loginFailures.recordFailure(user.email(), clientKey, now);
            if (outcome.throttled()) {
                log.warn(
                        "Change-password throttle applied; userId={}, clientHash={}, pairFailures={}, accountFailures={}, retryAt={}",
                        user.id(),
                        Integer.toHexString(clientKey.hashCode()),
                        outcome.pairFailures(),
                        outcome.accountFailures(),
                        outcome.retryAt());
                throw new LoginLockedException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
            }
            // Not the login's 401: to a signed-in client that status means its session has ended.
            throw new AuthException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
        }
        if (command.newPassword().equals(command.currentPassword())) {
            // Nothing would change, yet every session would be ended.
            throw new AuthException(AuthErrorCode.PASSWORD_UNCHANGED);
        }

        String newPasswordHash = passwordHasher.hash(command.newPassword());
        transactions.executeWithoutResult(status -> storeChangedPassword(user, newPasswordHash, now));
        // The right current password authenticates this client like a login: its pair is cleared and it becomes
        // known for the account, once the change has committed (the account counter stays).
        loginThrottleAfterCommit(() -> loginFailures.clearAfterSuccess(user.email(), clientKey),
                "counters not cleared after a password change; they expire on their own", user.id());
    }

    private void storeChangedPassword(AuthUser verified, String newPasswordHash, Instant now) {
        AuthUser user = authUsers.findByIdForUpdate(verified.id())
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
        user.ensureCanAuthenticate();
        // The password proven before the lock must still be the account's: a change or reset committed since wins.
        if (!user.passwordHash().equals(verified.passwordHash())) {
            throw new AuthException(AuthErrorCode.CONFLICT);
        }
        user.changePassword(newPasswordHash);
        long newEpoch = user.bumpSessionEpoch();
        authUsers.save(user);
        int revoked = refreshTokens.revokeAllActiveForUser(
                user.id(), RefreshTokenRevocationReason.PASSWORD_CHANGED, now);
        log.info("Password changed; userId={}, activeRefreshTokensRevoked={}, sessionEpoch={}",
                user.id(), revoked, newEpoch);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AuthResult refresh(RefreshTokenCommand command) {
        AuthResult rotated;
        try {
            rotated = transactions.execute(status -> rotate(command, false));
        } catch (ObjectOptimisticLockingFailureException lostRace) {
            // Another request rotated or revoked this token meanwhile (a double click, two tabs): its version
            // check failed and nothing of this attempt is stored. With the grace window on, it is presented
            // once more, as the replay it now is, and gets the winner's successor; otherwise, or if the
            // successor cannot be given, it is refused without ending anything.
            rotated = refreshReuseGrace.isZero() ? null : transactions.execute(status -> rotate(command, true));
            if (rotated == null) {
                throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
            }
        }
        if (rotated == null) {
            throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
        }
        // The presented token was valid, unexpired, unrevoked and within the family's lifetime: the
        // client stays known for the account (exempt from the account wait) without a password login,
        // once the rotation has committed (CL-F15 v3). Never reached on a failed refresh.
        if (command.clientKey() != null && !command.clientKey().isBlank()) {
            AuthUser user = rotated.user();
            String clientKey = command.clientKey();
            loginThrottleAfterCommit(() -> loginFailures.refreshKnownClient(user.email(), clientKey),
                    "known-client marker not refreshed after a token rotation; it expires on its own", user.id());
        }
        return rotated;
    }

    /**
     * The database part of a refresh. Returns null for a refusal whose revocations must still commit (the
     * caller then answers with the generic error); every other refusal throws and writes nothing.
     * {@code afterLostRace}: this request just lost the rotation of the same token, so a rotated token is
     * no sign of theft; it gets the grace replay or a plain refusal, never reuse detection.
     */
    private AuthResult rotate(RefreshTokenCommand command, boolean afterLostRace) {
        String tokenHash = refreshTokenHasher.hash(command.rawRefreshToken());
        RefreshToken existing = refreshTokens.findByTokenHash(tokenHash)
                .orElseThrow(() -> new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN));

        Instant now = clock.instant();
        if (existing.isExpired(now)) {
            throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
        }
        // Only a token that was rotated away can turn up in other hands while its successor is in use. One
        // ended any other way (sign-out, a password change, an operator, an earlier reuse detection) is
        // refused like an unknown token: nothing is written and no other session is touched.
        if (existing.isRevoked() && existing.revokedReason() != RefreshTokenRevocationReason.ROTATED) {
            throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
        }
        // The account row is locked before the token is acted on, as by everything that ends all of the
        // account's sessions: such an operation either committed first, and then the version check on this
        // token fails below, or it waits for this rotation and revokes the new token with the rest. The token
        // is not read again, so two requests rotating one token still end in one winner and one plain refusal.
        AuthUser user = authUsers.findByIdForUpdate(existing.userId()).orElse(null);
        if (existing.isRevoked()) {
            AuthResult replayed = replayUnusedSuccessor(command.rawRefreshToken(), existing, user, now);
            if (replayed != null) {
                return replayed;
            }
            if (afterLostRace) {
                throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
            }
            int revokedCount = refreshTokens.revokeActiveFamily(
                    existing.tokenFamilyId(),
                    RefreshTokenRevocationReason.REUSE_DETECTED,
                    now);
            if (revokedCount == 0) {
                // The family has already ended (its owner signed out, an operator ended it, or an earlier
                // replay was detected): nothing is left to protect. Refused like an ended token, with nothing
                // written, so replaying an old token cannot sign the user out of their other sessions again
                // and again.
                throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
            }
            existing.markReuseDetected();
            refreshTokens.save(existing);
            // Reuse means the family is compromised: also bump the session epoch so any
            // access token already minted from this session is rejected at the gateway
            // within its cache TTL, not left valid until its 15-minute expiry. Tolerant of a
            // missing user (keep the generic error) — the epoch bump is best-effort hardening.
            if (user != null) {
                long newEpoch = user.bumpSessionEpoch();
                authUsers.save(user);
                log.warn(
                        "Refresh token reuse detected; userId={}, tokenFamilyId={}, activeTokensRevoked={}, "
                                + "sessionEpoch={}",
                        existing.userId(), existing.tokenFamilyId(), revokedCount, newEpoch);
            }
            return null;
        }
        // Absolute session lifetime cap: the family has outlived its maximum age even
        // though this (current, non-revoked) token's sliding TTL is still valid. This is
        // a natural expiry, not reuse — revoke the remaining active family and reject with
        // the SAME generic error so a client cannot distinguish absolute from sliding
        // expiry.
        if (existing.isFamilyAbsoluteLifetimeExceeded(now, refreshAbsoluteTtl)) {
            int revokedCount = refreshTokens.revokeActiveFamily(
                    existing.tokenFamilyId(),
                    RefreshTokenRevocationReason.EXPIRED_CLEANUP,
                    now);
            log.info(
                    "Refresh rejected: token family exceeded absolute session lifetime; "
                            + "userId={}, tokenFamilyId={}, activeTokensRevoked={}",
                    existing.userId(),
                    existing.tokenFamilyId(),
                    revokedCount);
            return null;
        }

        if (user == null) {
            throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
        }
        user.ensureCanAuthenticate();

        // Rotate: the presented token is revoked and a fresh one is issued.
        existing.revoke(RefreshTokenRevocationReason.ROTATED, now);
        refreshTokens.save(existing);
        return issueTokens(user, existing, command.rawRefreshToken());
    }

    /**
     * The one replay a rotated token is allowed: shortly after its rotation, while its successor has not been
     * used, answered with that same successor (the client lost the answer of the rotation). Returns null
     * whenever any condition fails; the caller then treats the presentation as reuse. Runs under the account
     * lock, so the successor cannot be rotated meanwhile; the claim itself is one conditional update, so of
     * two replays at most one is granted and the other is reuse.
     */
    private AuthResult replayUnusedSuccessor(String rawToken, RefreshToken rotated, AuthUser user, Instant now) {
        if (refreshReuseGrace.isZero() || user == null || !user.emailVerified() || !user.status().canAuthenticate()
                || rotated.revokedAt() == null || now.isAfter(rotated.revokedAt().plus(refreshReuseGrace))
                || rotated.isFamilyAbsoluteLifetimeExceeded(now, refreshAbsoluteTtl)) {
            return null;
        }
        String rawSuccessor = successors.successorOf(rawToken);
        RefreshToken successor = refreshTokens.findByTokenHash(refreshTokenHasher.hash(rawSuccessor))
                .filter(candidate -> rotated.id().equals(candidate.parentTokenId()) && candidate.isActive(now))
                .orElse(null);
        if (successor == null || !refreshTokens.claimSuccessorReplay(
                rotated.id(), successor.id(), now.minus(refreshReuseGrace), now)) {
            return null;
        }
        IssuedAccessToken access = accessTokenIssuer.issue(user);
        graceReplays.increment();
        log.info("Rotated refresh token replayed within its grace window; userId={}, tokenFamilyId={}",
                user.id(), rotated.tokenFamilyId());
        return new AuthResult(user, access.token(), access.expiresAt(), rawSuccessor, successor.expiresAt());
    }

    public void logout(LogoutCommand command) {
        // Idempotent: revoking an unknown/already-revoked token is a no-op.
        // Single-device logout: revokes only the presented refresh token and does NOT
        // bump the session epoch, so this user's other devices keep working and their
        // already-issued access tokens live out their short TTL. Use logoutAll to kill
        // every session and invalidate access tokens immediately.
        String tokenHash = refreshTokenHasher.hash(command.rawRefreshToken());
        refreshTokens.findByTokenHash(tokenHash).ifPresent(token -> {
            if (!token.isRevoked()) {
                token.revoke(RefreshTokenRevocationReason.LOGOUT, clock.instant());
                refreshTokens.save(token);
            }
        });
    }

    /**
     * Global "log out everywhere" for the authenticated user: revokes every active
     * refresh token across all of the user's families and bumps the session epoch so
     * all outstanding access tokens are rejected at the gateway within its cache TTL.
     * Idempotent and safe to call repeatedly. The caller is identified by the validated
     * access token (not the refresh cookie), so it works even without a refresh cookie.
     */
    public void logoutAll(UUID userId) {
        AuthUser user = authUsers.findByIdForUpdate(userId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
        Instant now = clock.instant();
        int revoked = refreshTokens.revokeAllActiveForUser(
                user.id(), RefreshTokenRevocationReason.LOGOUT, now);
        long newEpoch = user.bumpSessionEpoch();
        authUsers.save(user);
        log.info("User {} logged out everywhere; activeRefreshTokensRevoked={}, sessionEpoch={}",
                user.id(), revoked, newEpoch);
    }

    /**
     * Current session epoch for a user, read by the gateway's per-request access-token
     * revocation check via the internal endpoint. Throws {@link AuthException}
     * ({@code USER_NOT_FOUND}) for an unknown id so the gateway can fail closed.
     */
    @Transactional(readOnly = true)
    public long sessionEpoch(UUID userId) {
        return authUsers.findById(userId)
                .map(AuthUser::sessionEpoch)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
    }

    /**
     * Idempotent handler for moderation's {@code UserSuspended} (consumed from
     * {@code parkio.moderation.action}): marks the auth account {@code SUSPENDED} so
     * login and refresh are rejected, and revokes every active refresh token across
     * the user's families so existing sessions cannot mint new access tokens.
     * Stale (out-of-order) events are ignored via {@code occurredAt >= statusChangedAt}.
     * Inbox-deduplicated; the status change, the revocations and the inbox record
     * commit in one transaction.
     *
     * <p>Auth-service is the registration source of truth, so an unknown {@code userId}
     * cannot be a not-yet-provisioned account — it is logged and acked (no pending
     * store needed here, unlike user-service profile provisioning).
     */
    public void handleUserSuspended(UserSuspendedEvent event) {
        if (!claimEvent(event.eventId(), UserSuspendedEvent.TYPE)) {
            return;
        }
        authUsers.findByIdForUpdate(event.userId()).ifPresentOrElse(user -> {
            if (user.hasRole(RoleName.SUPER_ADMIN) && !actsAsSuperAdmin(event.moderatorId())) {
                // The admin API lets only a SUPER_ADMIN act on a SUPER_ADMIN; a moderation decision may not
                // go around that rule.
                log.warn("Ignoring UserSuspended event {} for a SUPER_ADMIN account {}: the moderator is not one",
                        event.eventId(), user.id());
                return;
            }
            if (user.suspend(event.occurredAt())) {
                // Bump the session epoch in the same save so existing access tokens are
                // rejected at the gateway right away, alongside revoking the refresh tokens.
                user.bumpSessionEpoch();
                authUsers.save(user);
                int revoked = refreshTokens.revokeAllActiveForUser(
                        user.id(), RefreshTokenRevocationReason.ADMIN_REVOKED, clock.instant());
                log.info("User {} suspended by moderation event {}; activeRefreshTokensRevoked={}, sessionEpoch={}",
                        user.id(), event.eventId(), revoked, user.sessionEpoch());
            } else {
                log.info("Ignoring stale UserSuspended event {} for user {} (occurredAt {} < statusChangedAt {})",
                        event.eventId(), user.id(), event.occurredAt(), user.statusChangedAt());
            }
        }, () -> log.warn("UserSuspended event {} for unknown auth user {}; ignoring",
                event.eventId(), event.userId()));
    }

    /**
     * Idempotent handler for moderation's {@code UserRestored}: marks the auth account
     * {@code ACTIVE} again so future logins succeed. Refresh tokens revoked during the
     * suspension stay revoked — restoration never resurrects old sessions. Same
     * ordering/idempotency semantics as {@link #handleUserSuspended}.
     */
    public void handleUserRestored(UserRestoredEvent event) {
        if (!claimEvent(event.eventId(), UserRestoredEvent.TYPE)) {
            return;
        }
        authUsers.findById(event.userId()).ifPresentOrElse(user -> {
            if (user.restore(event.occurredAt())) {
                authUsers.save(user);
                log.info("User {} restored by moderation event {}", user.id(), event.eventId());
            } else {
                log.info("Ignoring stale UserRestored event {} for user {} (occurredAt {} < statusChangedAt {})",
                        event.eventId(), user.id(), event.occurredAt(), user.statusChangedAt());
            }
        }, () -> log.warn("UserRestored event {} for unknown auth user {}; ignoring",
                event.eventId(), event.userId()));
    }

    private boolean actsAsSuperAdmin(UUID moderatorId) {
        return moderatorId != null && authUsers.findById(moderatorId)
                .filter(moderator -> moderator.status() == com.parkio.auth.domain.AuthUserStatus.ACTIVE)
                .map(moderator -> moderator.hasRole(RoleName.SUPER_ADMIN))
                .orElse(false);
    }

    /**
     * The app language changed in user-service: auth-service's e-mails follow it. Deduplicated by
     * {@code eventId}; the latest {@code occurredAt} wins, since an older change can arrive after a newer one.
     * An unknown or erased account and a language auth-service does not support are ignored.
     */
    public void handlePreferredLocaleChanged(PreferredLocaleChangedEvent event) {
        if (!claimEvent(event.eventId(), PreferredLocaleChangedEvent.TYPE)) {
            return;
        }
        EmailLocale locale = EmailLocale.fromCode(event.preferredLocale()).orElse(null);
        if (locale == null || event.authUserId() == null || event.occurredAt() == null) {
            log.info("Ignoring PreferredLocaleChanged event {}: unsupported language or incomplete payload",
                    event.eventId());
            return;
        }
        boolean applied = authUsers.applyPreferredLocale(event.authUserId(), locale, event.occurredAt());
        log.debug("PreferredLocaleChanged event {} for user {}: applied={}", event.eventId(), event.authUserId(),
                applied);
    }

    private boolean claimEvent(UUID eventId, String eventType) {
        return inbox.tryClaim(eventId, eventType, clock.instant());
    }

    @Transactional(readOnly = true)
    public AuthUser currentUser(UUID userId) {
        return authUsers.findById(userId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
    }

    private AuthResult issueTokens(AuthUser user, RefreshToken parent, String parentRaw) {
        IssuedAccessToken access = accessTokenIssuer.issue(user);

        // A rotated token's successor is derived from it, so a replay inside the grace window can be answered
        // with the same successor. A login starts from a random token.
        String rawRefreshToken = parent == null ? tokenGenerator.generate() : successors.successorOf(parentRaw);
        Instant now = clock.instant();
        Instant refreshExpiresAt = now.plus(refreshTokenTtl);
        String tokenHash = refreshTokenHasher.hash(rawRefreshToken);
        // A login starts a new family (familyStartedAt = now); a rotation inherits the
        // parent's familyStartedAt so the absolute lifetime is never extended.
        RefreshToken refreshToken = parent == null
                ? RefreshToken.issueRoot(user.id(), tokenHash, refreshExpiresAt, now)
                : RefreshToken.issueChild(parent, tokenHash, refreshExpiresAt);
        refreshTokens.save(refreshToken);

        return new AuthResult(user, access.token(), access.expiresAt(), rawRefreshToken, refreshExpiresAt);
    }
}
