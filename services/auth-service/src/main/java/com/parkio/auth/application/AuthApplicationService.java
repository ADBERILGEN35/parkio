package com.parkio.auth.application;

import com.parkio.auth.application.admin.AdminAuditDetails;
import com.parkio.auth.application.admin.AdminAuditRecorder;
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
import com.parkio.auth.application.port.AccountExistsNoticeSender;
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
import com.parkio.auth.application.port.RegistrationInviteRepository;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.application.port.SecureTokenGenerator;
import com.parkio.auth.application.result.AuthResult;
import com.parkio.auth.application.result.IssuedAccessToken;
import com.parkio.auth.application.result.RegisterResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.EmailLocale;
import com.parkio.auth.domain.PasswordResetToken;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditResult;
import com.parkio.auth.domain.event.UserRegisteredEvent;
import com.parkio.auth.domain.event.UserRegistrationRestartedEvent;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import com.parkio.auth.domain.exception.MailBudgetSpentException;
import com.parkio.auth.domain.exception.RateLimitedException;
import com.parkio.auth.domain.exception.RefreshRaceLostException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Predicate;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.MeterRegistry;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.dao.PessimisticLockingFailureException;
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
    private final RegistrationInviteRepository registrationInvites;
    private final RegistrationMailLimiter registrationMailLimiter;
    private final AccountExistsNoticeSender accountExistsNoticeSender;
    private final LoginThrottleKeys logKeys;
    private final boolean enumerationSafeRegistration;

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
                                  MeterRegistry meterRegistry,
                                  RegistrationInviteRepository registrationInvites,
                                  RegistrationMailLimiter registrationMailLimiter,
                                  AccountExistsNoticeSender accountExistsNoticeSender,
                                  LoginThrottleKeys logKeys,
                                  @Value("${parkio.auth.registration.enumeration-safe:true}")
                                          boolean enumerationSafeRegistration) {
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
        this.registrationInvites = registrationInvites;
        this.registrationMailLimiter = registrationMailLimiter;
        this.accountExistsNoticeSender = accountExistsNoticeSender;
        this.logKeys = logKeys;
        this.enumerationSafeRegistration = enumerationSafeRegistration;
    }

    /** D-P22: how many PASSWORD_UNCHANGED answers one reset link gives; the last uses it up. */
    private int maxUnchangedPasswordAnswers = 3;

    /** S5: where registration mail goes after the commit; the caller's thread in tests built without Spring. */
    private Executor registrationMailDispatch = Runnable::run;

    /** Where a moderation decision on an account is recorded. */
    private AdminAuditRecorder adminAudit;

    /** How many mails go out and how many registrations a client sends; no limits in tests built without Spring. */
    private MailBudget mailBudget = (email, mail, asker) -> MailBudget.Place.WITHOUT_LIMITS;
    private RegistrationClientLimiter registrationClients = client -> Optional.empty();

    @Autowired
    public void useLimits(MailBudget mailBudget, RegistrationClientLimiter registrationClients) {
        this.mailBudget = mailBudget;
        this.registrationClients = registrationClients;
    }

    @Autowired
    public void useAdminAudit(AdminAuditRecorder adminAudit) {
        this.adminAudit = adminAudit;
    }

    @Autowired
    public void configureResetLinks(
            @Value("${parkio.security.password-reset.max-unchanged-answers:3}") int maxUnchangedPasswordAnswers) {
        if (maxUnchangedPasswordAnswers < 1) {
            throw new IllegalArgumentException("parkio.security.password-reset.max-unchanged-answers must be at least 1");
        }
        this.maxUnchangedPasswordAnswers = maxUnchangedPasswordAnswers;
    }

    /**
     * S5 (D-D1 pace): registration mail of every path is handed to the executor that already sends the public
     * recovery mail after the response, so no path waits for the provider on the request thread.
     */
    @Autowired
    public void useRegistrationMailDispatch(@Qualifier("authRecoveryDispatchExecutor") Executor dispatch) {
        this.registrationMailDispatch = dispatch;
    }

    /**
     * D-D1: every registration answers 201 in the same shape, whether or not the address has an account, and
     * every path does the same work: one password hash, one password comparison (D-D3 amendment (d)), one
     * transaction, and one mail or none. Which mail goes out depends on the account, never on the caller:
     *
     * <ul>
     *   <li>a new address: the account is created and its verification link is sent;</li>
     *   <li>an unverified account, registered again with its own password (D-D3 amendment (a)): with an expired
     *       link the registration takes it over (new link, same id); with a live link a fresh link replaces it.
     *       Either way the language and the typed name come from this registration;</li>
     *   <li>an unverified account, registered again with another password (D-D3 amendment (b)): the account keeps
     *       no password and gets a "choose a password" mail with a reset link; nobody's password is kept. When
     *       the account already has no password nothing is cancelled and a fresh link goes out only when the
     *       cooldown allows (amendment 00:30Z);</li>
     *   <li>any other account: its owner gets a notice that someone registered with the address
     *       ({@link AccountExistsNoticeSender}), in the account's language;</li>
     *   <li>an account being erased: nothing.</li>
     * </ul>
     *
     * <p>At most one registration mail per address goes out per {@code parkio.auth.registration.notice-cooldown}
     * ({@link RegistrationMailLimiter}) and within the {@link MailBudget}, taken the same way on every path. The
     * answer carries the new account's id, and a random id on every other path, so repeating a registration shows
     * nothing either. A client that sent too many is refused before anything about the address is looked up
     * ({@link RegistrationClientLimiter}).
     *
     * <p>D-D4, INVITE mode: the invite is checked first and reserved for the account that was created or taken
     * over; it is spent when that account verifies its address. Every registration with an invite also takes
     * it from the unverified account that held it before, so whichever path ran, the invite ends up unspent,
     * and the caller's own earlier registration with it cannot tell them which path that was. With
     * {@code parkio.auth.registration.enumeration-safe=false} an existing address is answered 409
     * EMAIL_ALREADY_EXISTS as before (a takeover still happens).
     *
     * <p>The mail goes out after the commit; a failed delivery does not undo the registration (the link can be
     * requested again).
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public RegisterResult register(RegisterCommand command) {
        String email = AuthUser.normalizeEmail(command.email());
        passwordPolicy.validate(command.rawPassword());
        registrationGate.assertRegistrationAllowed(email, command.inviteToken());
        registrationClients.take(command.clientKey()).ifPresent(wait -> {
            throw new RateLimitedException("Too many registrations.", wait);
        });
        String passwordHash = passwordHasher.hash(command.rawPassword());
        Compared compared = comparePassword(email, command.rawPassword());
        Instant now = clock.instant();
        String rawVerificationToken = tokenGenerator.generate();
        Instant verificationExpiresAt = now.plus(emailVerificationTtl);
        PendingLink link = new PendingLink(
                refreshTokenHasher.hash(rawVerificationToken), verificationExpiresAt, now);
        MailSlot slot = new MailSlot(email, compared.mail());
        Registration registration;
        try {
            registration = transactions.execute(status -> registerInTransaction(
                    email, command, passwordHash, compared.samePasswordHash(), link, slot));
        } catch (DataIntegrityViolationException ex) {
            // Two first registrations of one new address passed the check together; the unique index refused this
            // one. #994 review N1: it runs once more, now against the account the other created, under that row's
            // lock, so it ends as the second of two registrations in a row would (the password is compared again,
            // as that registration would have done). The mail slot taken by the first attempt goes with it.
            if (!Boolean.TRUE.equals(transactions.execute(status -> authUsers.existsByEmail(email)))) {
                throw ex;
            }
            String againSamePasswordHash = comparePassword(email, command.rawPassword()).samePasswordHash();
            registration = transactions.execute(
                    status -> registerInTransaction(email, command, passwordHash, againSamePasswordHash, link, slot));
        } catch (PessimisticLockingFailureException ex) {
            // #994 review N5: PostgreSQL chose this registration as a deadlock victim (an invite and the account
            // locked in the other order by another transaction) and rolled it back whole. It runs once more in a
            // new transaction, with the password compared again and the mail slot it already took; a second
            // failure reaches the caller.
            log.info("Registration retried after a lock failure; cause={}", ex.getClass().getSimpleName());
            String againSamePasswordHash = comparePassword(email, command.rawPassword()).samePasswordHash();
            registration = transactions.execute(
                    status -> registerInTransaction(email, command, passwordHash, againSamePasswordHash, link, slot));
        }
        if (registration.path() == RegistrationPath.INVITE_USED) {
            // S3: committed first, so the invite stays spent.
            throw new AuthException(AuthErrorCode.REGISTRATION_INVITE_INVALID);
        }
        sendRegistrationMail(registration, slot, rawVerificationToken);
        AuthUser answered = registration.path() == RegistrationPath.CREATED
                ? registration.account()
                : AuthUser.register(email, passwordHash, link.tokenHash(), link.expiresAt(), link.sentAt(),
                        command.locale(), Set.of(registration.userRole()), link.sentAt());
        return new RegisterResult(answered, verificationExpiresAt);
    }

    private enum RegistrationPath { CREATED, TAKEN_OVER, FRESH_LINK, CLEARED, NOTICE, NOTHING, INVITE_USED }

    /**
     * D-D3 amendment (d): the one BCrypt comparison of a registration, made before the write transaction so no
     * connection waits on it. An unverified account with a password is compared with the typed password; every
     * other path (a new address, a verified account, an account without a password) compares with the fixed
     * dummy hash, so each path costs the same. The write transaction treats the registration as "the same password"
     * only while the account still has that very hash.
     */
    private Compared comparePassword(String email, String rawPassword) {
        AuthUser existing = transactions.execute(status -> authUsers.findByEmail(email).orElse(null));
        if (existing != null && awaitsFirstVerification(existing) && existing.hasUsablePassword()) {
            return passwordHasher.matches(rawPassword, existing.passwordHash())
                    ? new Compared(existing.passwordHash(), MailBudget.Mail.LINK)
                    // Another password ends every link that the address has.
                    : new Compared(null, MailBudget.Mail.ONLY_LINK);
        }
        passwordHasher.compareWithoutAccount(rawPassword);
        return new Compared(null, existing == null || awaitsFirstVerification(existing)
                ? MailBudget.Mail.LINK : MailBudget.Mail.NOTICE);
    }

    /**
     * @param samePasswordHash the hash that matched, or null
     * @param mail             what will be mailed, as the account is now. The limits are asked before its row is locked,
     *                         so that no lock waits for their store; a registration in between can only make this mail
     *                         count as another kind
     */
    private record Compared(String samePasswordHash, MailBudget.Mail mail) {
    }

    private static boolean awaitsFirstVerification(AuthUser user) {
        return user.status() == AuthUserStatus.PENDING_VERIFICATION && !user.emailVerified();
    }

    private record Registration(RegistrationPath path, AuthUser account, Role userRole, boolean mayMail) {
    }

    private record PendingLink(String tokenHash, Instant expiresAt, Instant sentAt) {
    }

    /**
     * The mail of one registration: the address's cooldown and its place in the mail limits, taken at most once per
     * request, also across the N1 retry.
     */
    private final class MailSlot {
        private final String email;
        private final MailBudget.Mail mail;
        private Boolean taken;
        private MailBudget.Place place = MailBudget.Place.WITHOUT_LIMITS;

        private MailSlot(String email, MailBudget.Mail mail) {
            this.email = email;
            this.mail = mail;
        }

        private boolean take() {
            if (taken == null) {
                taken = ask();
            }
            return taken;
        }

        /**
         * Best effort: a store failure lets the mail go, as a registration without its link is worse than a repeat.
         * The mail limits are kept in the same store and are not asked then.
         */
        private boolean ask() {
            boolean cooledDown;
            try {
                cooledDown = registrationMailLimiter.tryAcquire(email);
            } catch (RuntimeException ex) {
                log.warn("Registration mail cooldown unavailable, mailing anyway; emailRef={}, cause={}",
                        emailRef(email), ex.getClass().getSimpleName());
                return true;
            }
            return cooledDown && limitsAllow();
        }

        private boolean limitsAllow() {
            try {
                releasingWhenNothingWentOut(() -> registrationMailLimiter.release(email),
                        () -> place = mailBudget.take(email, mail, MailBudget.Asker.REGISTRATION));
                return true;
            } catch (MailBudgetSpentException spent) {
                return false;
            }
        }

        private void giveBack() {
            place.giveBack();
            registrationMailLimiter.release(email);
        }
    }

    private Registration registerInTransaction(String email, RegisterCommand command, String passwordHash,
                                               String samePasswordHash, PendingLink link, MailSlot slot) {
        Instant now = link.sentAt();
        // INVITE mode: the invite is checked before the address (CL-F14.1) and taken from its earlier holder.
        Optional<RegistrationInviteRepository.HeldInvite> invite =
                registrationGate.holdInviteIfRequired(email, command.inviteToken());
        if (invite.isPresent() && heldByVerifiedAccount(invite.get(), now)) {
            return new Registration(RegistrationPath.INVITE_USED, null, null, false);
        }
        // Taken on every path once the request is admitted, so a refused invite does not use up the address's mail.
        boolean mayMail = slot.take();
        Role userRole = roles.findByName(RoleName.USER)
                .orElseThrow(() -> new IllegalStateException("USER role is not seeded"));
        // B1 (#994): the row lock serialises concurrent registrations of one address, so the second sees the
        // first's result instead of failing its versioned write (which would answer 409 only for existing addresses).
        AuthUser existing = authUsers.findByEmailForUpdate(email).orElse(null);
        // #994 review S2: restarts are stamped under the row lock, so their occurredAt follows the order auth applied
        // them (the request time can be older than a registration that took the lock first).
        Instant appliedAt = clock.instant();
        UUID target = existing == null ? null : existing.id();
        invite.ifPresent(held -> takeFromEarlierHolder(held, target));

        if (existing == null) {
            AuthUser user = AuthUser.register(email, passwordHash, link.tokenHash(), link.expiresAt(), now,
                    command.locale(), Set.of(userRole), now);
            invite.ifPresent(held -> user.assignRegistrationInvite(held.id()));
            AuthUser saved = authUsers.save(user);
            invite.ifPresent(held -> registrationInvites.reserve(held.id(), saved.id(), now));
            outbox.append(UserRegisteredEvent.of(
                    saved.id(), saved.email(), saved.preferredLocale(), now, command.displayName()));
            return new Registration(RegistrationPath.CREATED, saved, userRole, mayMail);
        }
        boolean pending = awaitsFirstVerification(existing);
        // D-D3 amendment (a): the same person again, only while the account still has the hash that matched.
        boolean samePassword = pending && samePasswordHash != null && samePasswordHash.equals(existing.passwordHash());
        UUID inviteId = invite.map(RegistrationInviteRepository.HeldInvite::id).orElse(null);
        if (pending && !samePassword && (enumerationSafeRegistration || existing.emailVerificationTokenExpired(now))) {
            return clearUnprovenRegistration(existing, command, inviteId, link, appliedAt, userRole, slot);
        }
        if (pending && existing.emailVerificationTokenExpired(now)) {
            // D-D3: the address was never confirmed and its link is gone; the same registrant starts again. The
            // stored hash is kept (it matched): a concurrent second submit of the same password then still matches
            // it and takes this path again, instead of seeing a new salt and clearing the person's own account.
            boolean heldAnInvite = existing.registrationInviteId() != null;
            existing.restartRegistration(existing.passwordHash(), link.tokenHash(), link.expiresAt(), now,
                    command.locale());
            existing.assignRegistrationInvite(inviteId);
            AuthUser saved = authUsers.save(existing);
            if (heldAnInvite) {
                // As on the clearing paths: every reservation is made with the account's invite set, so an account
                // without one holds no reservation to give back.
                registrationInvites.releaseReservationsOf(saved.id(), inviteId);
            }
            invite.ifPresent(held -> registrationInvites.reserve(held.id(), saved.id(), now));
            passwordResetTokens.consumeActiveForUser(saved.id(), now);
            outbox.append(UserRegistrationRestartedEvent.of(
                    saved.id(), command.displayName(), saved.preferredLocale(), appliedAt));
            log.info("Expired registration taken over; userId={}", saved.id());
            return new Registration(RegistrationPath.TAKEN_OVER, saved, userRole, mayMail);
        }
        if (!enumerationSafeRegistration) {
            slot.place.giveBack();
            throw new AuthException(AuthErrorCode.EMAIL_ALREADY_EXISTS);
        }
        if (existing.status().isErasureLocked()) {
            authUsers.touchForRegistration(existing.id());
            return new Registration(RegistrationPath.NOTHING, existing, userRole, mayMail);
        }
        if (pending) {
            // The same password with a live link: the account keeps its password and invite; the language and the
            // typed name come from this registration, and a fresh link replaces the old one (under the cooldown).
            existing.useRegistrationLocale(command.locale());
            if (mayMail) {
                existing.issueEmailVerificationToken(link.tokenHash(), link.expiresAt(), now);
            }
            AuthUser saved = authUsers.save(existing);
            outbox.append(UserRegistrationRestartedEvent.of(
                    saved.id(), command.displayName(), saved.preferredLocale(), appliedAt));
            return new Registration(RegistrationPath.FRESH_LINK, saved, userRole, mayMail);
        }
        // S5: one row write on this path as on the others, so a known address costs what a new one does.
        authUsers.touchForRegistration(existing.id());
        return new Registration(RegistrationPath.NOTICE, existing, userRole, mayMail);
    }

    /**
     * D-D3 amendment (b): a registration of an unverified address with a password other than the account's. Who
     * registered first cannot be told, so neither password is kept: the account keeps no usable password, its
     * verification link, open reset links and sessions end, its name goes back to the default (the event carries
     * none) and its language becomes this registration's. The address gets a "choose a password" mail with a
     * reset link, which only the mailbox owner can use; completing it verifies the address (D-D3 (1)). When no mail
     * may go out (the cooldown, or the hour's limit) the account is cleared all the same and "Forgot password"
     * finishes it. An account that still holds its own invite keeps it; one whose invite was moved away takes the
     * caller's, and one that never had an invite takes none (D-D4, S1, S1b).
     */
    private Registration clearUnprovenRegistration(AuthUser existing, RegisterCommand command, UUID inviteId,
                                                   PendingLink link, Instant appliedAt, Role userRole, MailSlot slot) {
        Instant now = link.sentAt();
        if (!existing.hasUsablePassword()) {
            return registerAgainWithoutAPassword(existing, command, inviteId, link, appliedAt, userRole, slot);
        }
        boolean keepsItsInvite = holdsLiveInvite(existing);
        boolean heldAnInvite = existing.registrationInviteId() != null;
        existing.clearForUnprovenRegistration(command.locale());
        boolean takesCallersInvite = heldAnInvite && !keepsItsInvite;
        if (takesCallersInvite) {
            existing.assignRegistrationInvite(inviteId);
        }
        AuthUser saved = authUsers.save(existing);
        if (takesCallersInvite) {
            attachCallersInvite(saved, inviteId, now);
        }
        passwordResetTokens.consumeActiveForUser(saved.id(), now);
        refreshTokens.revokeAllActiveForUser(saved.id(), RefreshTokenRevocationReason.PASSWORD_CHANGED, now);
        if (slot.taken) {
            passwordResetTokens.save(PasswordResetToken.issue(
                    saved.id(), link.tokenHash(), now.plus(resetLinkLife(slot.place)), now));
        }
        outbox.append(UserRegistrationRestartedEvent.of(saved.id(), null, saved.preferredLocale(), appliedAt));
        log.info("Unverified registration cleared for another password; userId={}", saved.id());
        return new Registration(RegistrationPath.CLEARED, saved, userRole, slot.taken);
    }

    /**
     * D-D3 amendment 00:30Z: "another password" for an account that already has no usable password. Nothing is
     * cancelled, so a stranger repeating it cannot lock the owner out: the finish and reset links already mailed
     * stay valid until they expire. A fresh finish link is added only when the mail cooldown allows. The invite
     * rules are those of the first clear (D-D4).
     */
    private Registration registerAgainWithoutAPassword(AuthUser existing, RegisterCommand command, UUID inviteId,
                                                       PendingLink link, Instant appliedAt, Role userRole,
                                                       MailSlot slot) {
        Instant now = link.sentAt();
        boolean keepsItsInvite = holdsLiveInvite(existing);
        boolean heldAnInvite = existing.registrationInviteId() != null;
        existing.useRegistrationLocale(command.locale());
        boolean takesCallersInvite = heldAnInvite && !keepsItsInvite;
        if (takesCallersInvite) {
            existing.assignRegistrationInvite(inviteId);
        }
        AuthUser saved = authUsers.save(existing);
        if (takesCallersInvite) {
            attachCallersInvite(saved, inviteId, now);
        }
        if (slot.taken) {
            passwordResetTokens.save(PasswordResetToken.issue(
                    saved.id(), link.tokenHash(), now.plus(resetLinkLife(slot.place)), now));
        }
        outbox.append(UserRegistrationRestartedEvent.of(saved.id(), null, saved.preferredLocale(), appliedAt));
        log.info("Unverified registration without a password registered again; userId={}", saved.id());
        return new Registration(RegistrationPath.CLEARED, saved, userRole, slot.taken);
    }

    /**
     * S1 (#994 review): whether the account still holds its own invite, reserved for it and unspent. Such an
     * account keeps it when another password registers its address (D-D4 made exact: registering an address that
     * already has an account reserves nothing for that account), so an invite holder can neither replace the
     * owner's invite nor, by spending their own elsewhere, take away the owner's way to finish.
     */
    private boolean holdsLiveInvite(AuthUser account) {
        UUID own = account.registrationInviteId();
        return own != null && registrationInvites.isReservedUnspentFor(own, account.id());
    }

    /**
     * #994 review S1b: only an account whose own invite was moved away (it names an invite no longer reserved for
     * it) takes the caller's invite, as the takeover does, and gives back whatever it still held. That account
     * could not be verified without an invite of its own (D-D4). An account that never had an invite verifies
     * freely, so it takes none: a caller who spent the invite elsewhere afterwards could otherwise stop its finish.
     */
    private void attachCallersInvite(AuthUser saved, UUID inviteId, Instant now) {
        registrationInvites.releaseReservationsOf(saved.id(), inviteId);
        if (inviteId != null) {
            registrationInvites.reserve(inviteId, saved.id(), now);
        }
    }

    /**
     * S3: an invite reserved for an account that has verified its address was used, even when it was not spent
     * (that account verified under an older image, which did not spend reserved invites). It is spent now and
     * admits no one else. Decided under the invite's lock.
     */
    private boolean heldByVerifiedAccount(RegistrationInviteRepository.HeldInvite invite, Instant now) {
        UUID holder = invite.reservedByUserId();
        if (holder == null) {
            return false;
        }
        boolean verified = authUsers.findById(holder).map(AuthUser::emailVerified).orElse(false);
        if (verified) {
            registrationInvites.spendReservedFor(invite.id(), holder, now);
            log.info("Invite reserved for a verified account refused and spent; inviteId={}", invite.id());
        }
        return verified;
    }

    /**
     * The invite leaves the unverified account that held it, whose link stops working with it: that account
     * would otherwise keep a claim on an invite someone has registered with again.
     */
    private void takeFromEarlierHolder(RegistrationInviteRepository.HeldInvite invite, UUID target) {
        UUID holder = invite.reservedByUserId();
        if (holder == null || holder.equals(target)) {
            return;
        }
        registrationInvites.reserve(invite.id(), null, clock.instant());
        authUsers.findById(holder)
                .filter(user -> !user.emailVerified() && invite.id().equals(user.registrationInviteId()))
                .ifPresent(user -> {
                    user.withdrawEmailVerificationToken();
                    authUsers.save(user);
                });
    }

    /**
     * Handed to the dispatch executor on every path, mail or none, so the request thread does the same on each
     * (S5); the provider call happens after the response.
     */
    private void sendRegistrationMail(Registration registration, MailSlot slot, String rawVerificationToken) {
        registrationMailDispatch.execute(() -> deliverRegistrationMail(registration, slot, rawVerificationToken));
    }

    private void deliverRegistrationMail(Registration registration, MailSlot slot, String rawVerificationToken) {
        if (!registration.mayMail()) {
            return;
        }
        if (registration.path() == RegistrationPath.NOTHING) {
            slot.place.giveBack();
            return;
        }
        String email = slot.email;
        AuthUser account = registration.account();
        try {
            releasingWhenNothingWentOut(slot::giveBack, () -> {
                if (registration.path() == RegistrationPath.NOTICE) {
                    accountExistsNoticeSender.sendAccountExistsNotice(email, account.preferredLocale());
                } else if (registration.path() == RegistrationPath.CLEARED) {
                    mailResetLink(email, rawVerificationToken, account.preferredLocale(), true, slot.place);
                } else {
                    emailVerificationSender.sendVerificationLink(
                            email, rawVerificationToken, account.preferredLocale());
                }
            });
        } catch (RuntimeException ex) {
            log.warn("Registration e-mail not sent, a link can be requested again; emailRef={}, cause={}",
                    emailRef(email), ex.getClass().getSimpleName());
            if (registration.path() == RegistrationPath.CLEARED) {
                endLinkThatMayNotHaveArrived(rawVerificationToken);
            }
        }
    }

    /**
     * As for a requested reset, a link counts only when its mail went out. Kept, it would count as the address's
     * working link and hold back the next one above the limit.
     */
    private void endLinkThatMayNotHaveArrived(String rawToken) {
        try {
            transactions.executeWithoutResult(status -> passwordResetTokens
                    .findByTokenHash(refreshTokenHasher.hash(rawToken))
                    .ifPresent(link -> {
                        link.consume(clock.instant());
                        passwordResetTokens.save(link);
                    }));
        } catch (RuntimeException ex) {
            log.warn("The link of a mail that failed was not ended; cause={}", ex.getClass().getSimpleName());
        }
    }

    /** A pseudonym of the address for logs (AUTHINF-11), never the address or a plain hash of it. */
    private String emailRef(String email) {
        return logKeys.logPseudonym(email);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AuthResult login(LoginCommand command) {
        return signIn(command, false);
    }

    /**
     * C1: a short session for a suspended account to see its decisions and appeal them, and nothing else (the
     * gateway admits its audience on those routes only, while the account is suspended). The credentials are
     * checked exactly as at sign-in, on the same throttle budget; then only a suspended account gets one
     * (409 {@code ACCOUNT_NOT_SUSPENDED} for an active one). No refresh token and no session row: when it ends,
     * the user asks for another.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AuthResult appealSession(LoginCommand command) {
        return signIn(command, true);
    }

    /** Sign-in, or with {@code appeal} the appeal session: one password check, throttle and dummy hash for both. */
    private AuthResult signIn(LoginCommand command, boolean appeal) {
        String email = AuthUser.normalizeEmail(command.email());
        String clientKey = command.clientKey() == null || command.clientKey().isBlank()
                ? LoginFailureTracker.UNKNOWN_CLIENT
                : command.clientKey();
        Instant now = clock.instant();
        // Claims the running waits before the password is checked, so concurrent attempts get one evaluation per wait.
        Duration wait = loginFailures.admit(email, clientKey, now);
        if (!wait.isZero()) {
            log.warn("Login throttled; emailRef={}, clientRef={}, retryAfterSeconds={}",
                    emailRef(email), logKeys.logPseudonym(clientKey),
                    wait.toSeconds());
            throw new LoginLockedException(wait);
        }

        AuthUser user = transactions.execute(status -> authUsers.findByEmail(email).orElse(null));
        boolean passwordMatches;
        if (user == null || !user.hasUsablePassword()) {
            // As costly as a wrong password for a real account, so the time does not tell an
            // unknown e-mail apart (CL-F14.2), nor an account that has no password (D-D3 amendment (d)).
            passwordHasher.compareWithoutAccount(command.rawPassword());
            passwordMatches = false;
        } else {
            passwordMatches = passwordHasher.matches(command.rawPassword(), user.passwordHash());
        }
        if (!passwordMatches) {
            LoginFailureTracker.LoginFailureOutcome outcome = loginFailures.recordFailure(email, clientKey, now);
            if (outcome.throttled()) {
                log.warn(
                        "Login throttle applied; emailRef={}, clientRef={}, pairFailures={}, accountFailures={}, retryAt={}",
                        emailRef(email),
                        logKeys.logPseudonym(clientKey),
                        outcome.pairFailures(),
                        outcome.accountFailures(),
                        outcome.retryAt());
                throw new LoginLockedException(outcome.delay());
            }
            throw new AuthException(AuthErrorCode.INVALID_CREDENTIALS);
        }
        if (appeal) {
            user.ensureCanAppeal();
            loginFailures.clearAfterSuccess(email, clientKey);
            IssuedAccessToken access = accessTokenIssuer.issueAppeal(user);
            log.info("Appeal session issued; userId={}", user.id());
            return new AuthResult(user, access.token(), access.expiresAt(), null, null);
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
        // D-D3 amendment: an account without a password verifies only through a reset (which sets one).
        if (user.emailVerified() || user.emailVerificationTokenExpired(now) || !user.hasUsablePassword()) {
            throw new AuthException(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        }
        if (!spendRegistrationInvite(user, now)) {
            throw new AuthException(AuthErrorCode.INVALID_VERIFICATION_TOKEN);
        }
        user.verifyEmail(now);
        return authUsers.save(user);
    }

    /**
     * D-D4: an account that registered with an invite verifies only by spending it, so one invite admits at most
     * one verified account. Accounts without one (open registration, or registered before invites were reserved,
     * when the invite was spent at registration) verify freely. Run before the account is saved: a registration
     * that is taking the invite meanwhile holds its lock, and this waits for it and then finds it gone.
     */
    private boolean spendRegistrationInvite(AuthUser user, Instant now) {
        return user.registrationInviteId() == null
                || registrationInvites.spendReservedFor(user.registrationInviteId(), user.id(), now);
    }

    /** The cooldown is asked at once, for every address alike; what depends on the account runs {@code afterwards}. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void resendVerification(ResendVerificationCommand command, Executor afterwards) {
        String email = AuthUser.normalizeEmail(command.email());
        if (!takeCooldown(email, verificationResendLimiter::tryAcquire)) {
            log.info("Email verification resend suppressed by cooldown; emailRef={}",
                    emailRef(email));
            return;
        }
        afterwards.execute(() -> releasingWhenNothingWentOut(() -> verificationResendLimiter.release(email),
                () -> transactions
                        .execute(status -> authUsers.findByEmail(email).filter(AuthApplicationService::awaitsVerification))
                        .ifPresent(user -> sendThenStoreVerificationToken(user, MailBudget.Asker.UNVERIFIED))));
    }

    /**
     * Without its store the cooldown limits nothing, and neither do the gateway's rate limits, which use the same one:
     * no mail goes out, and the caller hears it (503) instead of waiting for a mail nobody sends.
     */
    private boolean takeCooldown(String email, Predicate<String> cooldown) {
        try {
            return cooldown.test(email);
        } catch (RuntimeException ex) {
            log.warn("Mail cooldown unavailable, request refused; emailRef={}, cause={}",
                    emailRef(email), ex.getClass().getSimpleName());
            throw new AuthException(AuthErrorCode.EMAIL_DELIVERY_UNAVAILABLE);
        }
    }

    /**
     * Runs work for which a request cooldown or a place in the mail limits was taken. That is given back only when
     * it is certain that nothing went out, so that the next request is not dropped: the mail provider answered that
     * it did not take the message or could not be reached, or the mail limits kept it back. After any other failure
     * the message may have been delivered, so the cooldown stays, or repeated requests could each send one. A
     * failing release never hides the first failure.
     */
    private static void releasingWhenNothingWentOut(Runnable release, Runnable work) {
        try {
            work.run();
        } catch (RuntimeException ex) {
            if (ex instanceof MailBudgetSpentException
                    || ex instanceof EmailDeliveryFailure failure && failure.nothingWentOut()) {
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
     * respects the per-email cooldown, and says how long it lasts ({@link RateLimitedException}): an admin
     * may know that the account exists, unlike a caller of the public resend, which stays silent about it.
     * Uses the locale stored at registration.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void resendVerificationForUser(AuthUser user) {
        if (user.emailVerified()) {
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "User is already verified.");
        }
        if (!takeCooldown(user.email(), verificationResendLimiter::tryAcquire)) {
            throw new RateLimitedException("Verification resend is on cooldown.",
                    verificationResendLimiter.retryAfter(user.email()));
        }
        releasingWhenNothingWentOut(() -> verificationResendLimiter.release(user.email()), () -> {
            if (!sendThenStoreVerificationToken(user, MailBudget.Asker.ADMIN)) {
                // #994 review N6: a cleared account that cannot reset (its invite went to another registration).
                // Nothing was sent, so the cooldown taken for it is given back (N2).
                verificationResendLimiter.release(user.email());
                throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION,
                        "No link can be sent: the account has no password and cannot set one.");
            }
        });
    }

    /** The usual mail says "1 hour"; the last one that an address gets for now names the longer life of its link. */
    private void mailResetLink(String email, String rawToken, EmailLocale locale, boolean finishRegistration,
                               MailBudget.Place place) {
        Duration life = resetLinkLife(place);
        if (life.compareTo(passwordResetTtl) > 0) {
            passwordResetEmailSender.sendLastLinkForNow(email, rawToken, locale, finishRegistration, life);
        } else if (finishRegistration) {
            passwordResetEmailSender.sendFinishRegistrationLink(email, rawToken, locale);
        } else {
            passwordResetEmailSender.sendResetLink(email, rawToken, locale);
        }
    }

    /** Whoever knows an address can use up its mails, so the last one keeps its link until the next can go out. */
    private Duration resetLinkLife(MailBudget.Place place) {
        return place.untilNextMail().compareTo(passwordResetTtl) > 0 ? place.untilNextMail() : passwordResetTtl;
    }

    /**
     * The link is sent first and stored once the provider has taken it, with no connection held during the
     * call. A failed or withheld delivery therefore leaves the previous link valid, as when both ran in one
     * transaction. False when nothing was sent: an account without a password that cannot reset.
     */
    private boolean sendThenStoreVerificationToken(AuthUser user, MailBudget.Asker asker) {
        if (!user.hasUsablePassword()) {
            // D-D3 amendment (c): an account without a password gets the choose-a-password mail (a reset link),
            // never a verification link, under the same cooldown.
            if (!canReset(user)) {
                return false;
            }
            sendThenStoreResetToken(user, user.preferredLocale(), true, asker);
            return true;
        }
        Instant now = clock.instant();
        String rawVerificationToken = tokenGenerator.generate();
        Instant expiresAt = now.plus(emailVerificationTtl);
        MailBudget.Place place = mailBudget.take(user.email(), MailBudget.Mail.LINK, asker);
        releasingWhenNothingWentOut(place::giveBack, () -> emailVerificationSender.sendVerificationLink(
                user.email(), rawVerificationToken, user.preferredLocale()));
        transactions.executeWithoutResult(status -> authUsers.findById(user.id())
                .filter(AuthApplicationService::awaitsVerification)
                .filter(AuthUser::hasUsablePassword)
                .ifPresent(current -> {
                    current.issueEmailVerificationToken(
                            refreshTokenHasher.hash(rawVerificationToken), expiresAt, now);
                    authUsers.save(current);
                }));
        return true;
    }

    /** The cooldown is asked at once, for every address alike; what depends on the account runs {@code afterwards}. */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void forgotPassword(ForgotPasswordCommand command, Executor afterwards) {
        String email = AuthUser.normalizeEmail(command.email());
        if (!takeCooldown(email, passwordResetLimiter::tryAcquire)) {
            log.info("Password reset request suppressed by cooldown; emailRef={}",
                    emailRef(email));
            return;
        }
        // Written in the account's language, like the verification link: the page asking may be anyone's.
        afterwards.execute(() -> releasingWhenNothingWentOut(() -> passwordResetLimiter.release(email),
                () -> transactions
                        .execute(status -> authUsers.findByEmail(email).filter(this::canReset))
                        .ifPresent(user -> sendThenStoreResetToken(user, user.preferredLocale(), false,
                                user.emailVerified() ? MailBudget.Asker.VERIFIED : MailBudget.Asker.UNVERIFIED))));
    }

    /**
     * D-D3: an unverified account gets a reset link as well; completing the reset proves the mailbox and verifies
     * the address. AU-4: so does a suspended one whose address is verified, because its appeal needs the password
     * (D-A1); it stays suspended. A banned account and one that is erased or being erased never do.
     */
    private static boolean mayResetPassword(AuthUser user) {
        return user.emailVerified()
                ? user.status().canAuthenticate() || user.status() == AuthUserStatus.SUSPENDED
                : user.status() == AuthUserStatus.PENDING_VERIFICATION;
    }

    /**
     * C12/C21: the one test of "can this account complete a reset", shared by the reset mail, the link check and
     * the reset itself. An unverified account that registered with an invite verifies by spending it, so it can
     * reset only while the invite is still reserved for it (D-D4: a later registration may have taken it).
     */
    private boolean canReset(AuthUser user) {
        if (!mayResetPassword(user)) {
            return false;
        }
        return user.emailVerified()
                || user.registrationInviteId() == null
                || registrationInvites.isReservedUnspentFor(user.registrationInviteId(), user.id());
    }

    /**
     * Sent first and stored afterwards, like the verification link: a failed delivery keeps the earlier link. Without
     * a link that works the address's own mail limit holds nothing back: somebody else may have used it up.
     */
    private void sendThenStoreResetToken(AuthUser user, EmailLocale locale, boolean finishRegistration,
                                         MailBudget.Asker asker) {
        Instant now = clock.instant();
        String rawResetToken = tokenGenerator.generate();
        boolean hasALink = Boolean.TRUE.equals(
                transactions.execute(status -> passwordResetTokens.hasActiveForUser(user.id(), now)));
        MailBudget.Place place = mailBudget.take(
                user.email(), hasALink ? MailBudget.Mail.LINK : MailBudget.Mail.ONLY_LINK, asker);
        releasingWhenNothingWentOut(place::giveBack,
                () -> mailResetLink(user.email(), rawResetToken, locale, finishRegistration, place));
        transactions.executeWithoutResult(status -> authUsers.findById(user.id())
                .filter(this::canReset)
                .ifPresent(current -> {
                    passwordResetTokens.consumeActiveForUser(current.id(), now);
                    PasswordResetToken resetToken = PasswordResetToken.issue(
                            current.id(),
                            refreshTokenHasher.hash(rawResetToken),
                            now.plus(resetLinkLife(place)),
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
        AuthUser current = transactions.execute(status -> resettableAccount(usableResetToken(tokenHash, now)));
        UUID userId = current.id();
        // E2E-WA-22 / D-P22: the current password is not a new one. The link allows this answer a few times (the
        // last uses it up), so a link cannot be used to test guesses of the current password without limit.
        if (current.hasUsablePassword() && passwordHasher.matches(command.newPassword(), current.passwordHash())) {
            boolean counted = Boolean.TRUE.equals(transactions.execute(status -> passwordResetTokens
                    .recordUnchangedPasswordAnswer(tokenHash, maxUnchangedPasswordAnswers, now)));
            throw new AuthException(counted ? AuthErrorCode.PASSWORD_UNCHANGED : AuthErrorCode.INVALID_RESET_TOKEN);
        }
        String newPasswordHash = passwordHasher.hash(command.newPassword());
        // #994 review N5: an unverified account spends its invite here; that invite is locked before the account,
        // in the order registration and verification take them, so neither waits on the other in a cycle.
        UUID inviteFirst = current.emailVerified() ? null : current.registrationInviteId();
        AuthUser user = transactions.execute(
                status -> storeResetPassword(userId, inviteFirst, tokenHash, newPasswordHash, now));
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

    /**
     * C12: whether a reset link can still be used, without using it: the same checks as completing the reset.
     * Answers nothing else about the account.
     */
    @Transactional(readOnly = true)
    public void checkResetToken(String rawToken) {
        if (rawToken == null || rawToken.isBlank()) {
            throw new AuthException(AuthErrorCode.INVALID_RESET_TOKEN);
        }
        resettableAccount(usableResetToken(refreshTokenHasher.hash(rawToken), clock.instant()));
    }

    private AuthUser resettableAccount(PasswordResetToken resetToken) {
        return authUsers.findById(resetToken.userId())
                .filter(this::canReset)
                .orElseThrow(() -> new AuthException(AuthErrorCode.INVALID_RESET_TOKEN));
    }

    private AuthUser storeResetPassword(UUID userId, UUID inviteFirst, String tokenHash, String newPasswordHash,
                                        Instant now) {
        if (inviteFirst != null) {
            registrationInvites.lockById(inviteFirst);
        }
        AuthUser user = authUsers.findByIdForUpdate(userId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.INVALID_RESET_TOKEN));
        PasswordResetToken resetToken = usableResetToken(tokenHash, now);
        if (!canReset(user)) {
            throw new AuthException(AuthErrorCode.INVALID_RESET_TOKEN);
        }
        if (!user.emailVerified()) {
            // D-D3: the link went to the address, so using it proves the mailbox, as the verification link does.
            if (!spendRegistrationInvite(user, now)) {
                throw new AuthException(AuthErrorCode.INVALID_RESET_TOKEN);
            }
            user.verifyEmail(now);
        }

        user.changePassword(newPasswordHash);
        long newEpoch = user.bumpSessionEpoch();
        authUsers.save(user);
        resetToken.consume(now);
        passwordResetTokens.save(resetToken);
        // A registered-again account may hold several live finish links (D-D3 amendment 00:30Z): one finishes.
        passwordResetTokens.consumeActiveForUser(user.id(), now);
        int revoked = refreshTokens.revokeAllActiveForUser(
                user.id(), RefreshTokenRevocationReason.PASSWORD_CHANGED, now);
        outbox.append(UserSessionsRevokedEvent.everySession(
                user.id(), UserSessionsRevokedEvent.Reason.PASSWORD_RESET, now));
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
        // the account, and a throttled attempt is answered like a throttled login.
        String clientKey = command.clientKey() == null || command.clientKey().isBlank()
                ? LoginFailureTracker.UNKNOWN_CLIENT
                : command.clientKey();
        Instant now = clock.instant();
        Duration wait = loginFailures.admit(user.email(), clientKey, now);
        if (!wait.isZero()) {
            log.warn("Change-password throttled; userId={}, clientRef={}, retryAfterSeconds={}",
                    user.id(), logKeys.logPseudonym(clientKey), wait.toSeconds());
            throw new LoginLockedException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT, wait);
        }
        if (!passwordHasher.matches(command.currentPassword(), user.passwordHash())) {
            LoginFailureTracker.LoginFailureOutcome outcome = loginFailures.recordFailure(user.email(), clientKey, now);
            if (outcome.throttled()) {
                log.warn(
                        "Change-password throttle applied; userId={}, clientRef={}, pairFailures={}, accountFailures={}, retryAt={}",
                        user.id(),
                        logKeys.logPseudonym(clientKey),
                        outcome.pairFailures(),
                        outcome.accountFailures(),
                        outcome.retryAt());
                throw new LoginLockedException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT, outcome.delay());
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
        outbox.append(UserSessionsRevokedEvent.everySession(
                user.id(), UserSessionsRevokedEvent.Reason.PASSWORD_CHANGED, now));
        log.info("Password changed; userId={}, activeRefreshTokensRevoked={}, sessionEpoch={}",
                user.id(), revoked, newEpoch);
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AuthResult refresh(RefreshTokenCommand command) {
        AuthResult rotated;
        try {
            rotated = transactions.execute(status -> rotate(command, false));
        } catch (OptimisticLockingFailureException lostRace) {
            // Another request rotated or revoked this token meanwhile (a double click, two tabs): its version
            // check failed and nothing of this attempt is stored. It is presented once more, as the replay it
            // now is, and gets the winner's successor within the grace window; if the successor cannot be given,
            // or the token was ended, it is refused without ending anything.
            rotated = transactions.execute(status -> rotate(command, true));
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
        // Only a token that was rotated away can turn up in other hands while its successor is in use. One
        // ended any other way (sign-out, a password change, an operator, an earlier reuse detection) is
        // refused like an unknown token: nothing is written and no other session is touched. A session the
        // account's suspension ended is told so (D-A2), expired or not, so the app can offer the appeal
        // instead of a sign-in that would be refused.
        if (existing.isRevoked() && existing.revokedReason() != RefreshTokenRevocationReason.ROTATED) {
            if (endedBySuspension(existing)) {
                throw new AuthException(AuthErrorCode.USER_NOT_ACTIVE);
            }
            throw new AuthException(AuthErrorCode.INVALID_REFRESH_TOKEN);
        }
        if (existing.isExpired(now)) {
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
                throw new RefreshRaceLostException();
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
            outbox.append(UserSessionsRevokedEvent.oneSession(existing.userId(),
                    UserSessionsRevokedEvent.Reason.REFRESH_TOKEN_REUSE, existing.tokenFamilyId(), now));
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
     * D-A2: the token was ended by the account's current suspension (the account is suspended, and the token was
     * revoked when the suspension took effect or later), as opposed to a session that had ended before it.
     */
    private boolean endedBySuspension(RefreshToken token) {
        if (token.revokedAt() == null) {
            return false;
        }
        return authUsers.findById(token.userId())
                .filter(user -> user.status() == AuthUserStatus.SUSPENDED && user.statusChangedAt() != null)
                .map(user -> !token.revokedAt().isBefore(user.statusChangedAt()))
                .orElse(false);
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
        IssuedAccessToken access = accessTokenIssuer.issue(user, rotated.tokenFamilyId());
        graceReplays.increment();
        log.info("Rotated refresh token replayed within its grace window; userId={}, tokenFamilyId={}",
                user.id(), rotated.tokenFamilyId());
        return new AuthResult(user, access.token(), access.expiresAt(), rawSuccessor, successor.expiresAt());
    }

    /**
     * Ends the session the presented refresh token belongs to, also when a refresh has already replaced that token
     * (its answer was lost, or somebody else refreshed first). Returns false, and ends nothing, when the command
     * expects an account ({@code expectedUserId}, C27) and the token's session is a live one of another account:
     * the client meant to sign out an account it no longer holds the session of (an older tab after an account
     * switch), and ending the other account's session would sign that account out instead.
     */
    public boolean logout(LogoutCommand command) {
        // Idempotent: an unknown token, or one whose session has ended, is a no-op. So is a replaced token past
        // its own lifetime, which a refresh does not act on either.
        // Single-device logout: revokes only the token family of the presented token and does NOT
        // bump the session epoch, so this user's other devices keep working and their
        // already-issued access tokens live out their short TTL. Use logoutAll to kill
        // every session and invalidate access tokens immediately.
        String tokenHash = refreshTokenHasher.hash(command.rawRefreshToken());
        Instant now = clock.instant();
        RefreshToken token = refreshTokens.findByTokenHash(tokenHash).orElse(null);
        if (token == null || token.isRevoked() && token.isExpired(now)) {
            return true;
        }
        // The account row first, as for everything that ends or renews a session: a refresh under way either
        // commits first, and its new token is ended here, or it finds its token ended and is refused.
        authUsers.findByIdForUpdate(token.userId());
        if (command.expectedUserId() != null && !token.userId().equals(command.expectedUserId())
                && refreshTokens.findActiveSessionsForUser(token.userId(), now).stream()
                        .anyMatch(active -> active.tokenFamilyId().equals(token.tokenFamilyId()))) {
            log.info("Sign-out for another account than the session's refused; nothing revoked");
            return false;
        }
        refreshTokens.revokeActiveFamily(token.tokenFamilyId(), RefreshTokenRevocationReason.LOGOUT, now);
        return true;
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
        outbox.append(UserSessionsRevokedEvent.everySession(
                user.id(), UserSessionsRevokedEvent.Reason.SIGN_OUT_EVERYWHERE, now));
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
        // The lock every change of the SUPER_ADMIN population takes, before the account's own, as an admin-panel
        // suspension does: this one may take the last SUPER_ADMIN who can sign in.
        roles.findByNameForUpdate(RoleName.SUPER_ADMIN);
        authUsers.findByIdForUpdate(event.userId()).ifPresentOrElse(user -> {
            AuthErrorCode refusal = refusalOfSuperAdminChange(user, event.moderatorId(), true);
            if (refusal != null) {
                log.warn("Ignoring UserSuspended event {} for a SUPER_ADMIN account {}: {}",
                        event.eventId(), user.id(), refusal);
                auditDecision(AdminAuditAction.ADMIN_USER_SUSPENDED, AdminAuditResult.FAILURE, event.moderatorId(),
                        user.id(), AdminAuditDetails.ofModerationCase(event.caseId(), event.caseReason())
                                .withErrorCode(refusal.name()));
                if (user.status() == AuthUserStatus.ACTIVE || user.status() == AuthUserStatus.PENDING_VERIFICATION) {
                    takeBackSuspension(user.id(), event.occurredAt());
                }
                return;
            }
            if (user.suspend(event.occurredAt(), event.caseId())) {
                // Bump the session epoch in the same save so existing access tokens are
                // rejected at the gateway right away, alongside revoking the refresh tokens.
                user.bumpSessionEpoch();
                authUsers.save(user);
                int revoked = refreshTokens.revokeAllActiveForUser(
                        user.id(), RefreshTokenRevocationReason.ADMIN_REVOKED, clock.instant());
                auditDecision(AdminAuditAction.ADMIN_USER_SUSPENDED, AdminAuditResult.SUCCESS, event.moderatorId(),
                        user.id(), AdminAuditDetails.ofModerationCase(event.caseId(), event.caseReason())
                                .withRevokedCount(revoked));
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
     * Idempotent handler for moderation's {@code UserRestored}: lifts the account's suspension ({@link
     * AuthUser#restore}). Refresh tokens revoked during the suspension stay revoked — restoration never
     * resurrects old sessions. Same ordering/idempotency semantics as {@link #handleUserSuspended}.
     */
    public void handleUserRestored(UserRestoredEvent event) {
        if (!claimEvent(event.eventId(), UserRestoredEvent.TYPE)) {
            return;
        }
        authUsers.findById(event.userId()).ifPresentOrElse(user -> {
            AuthErrorCode refusal = user.status() == AuthUserStatus.SUSPENDED
                    ? refusalOfSuperAdminChange(user, event.moderatorId(), false) : null;
            if (refusal != null) {
                log.warn("Ignoring UserRestored event {} for a SUPER_ADMIN account {}: {}",
                        event.eventId(), user.id(), refusal);
                auditDecision(AdminAuditAction.ADMIN_USER_REACTIVATED, AdminAuditResult.FAILURE, event.moderatorId(),
                        user.id(), AdminAuditDetails.ofModerationCase(namedCase(event), event.caseReason())
                                .withErrorCode(refusal.name()));
                takeBackRestore(user.id(), event.occurredAt());
                return;
            }
            if (!user.suspensionLiftableBy(event.caseId())) {
                // D-A5: the restore lifts another decision than the one behind this suspension.
                log.info("Ignoring UserRestored event {} for user {}: it names case {}, the suspension is case {}",
                        event.eventId(), user.id(), event.caseId(), user.suspensionCaseId());
                return;
            }
            boolean wasSuspended = user.status() == AuthUserStatus.SUSPENDED;
            if (user.restore(event.occurredAt())) {
                authUsers.save(user);
                if (wasSuspended) {
                    // A restore of an account that is already active changes nothing worth a row.
                    auditDecision(AdminAuditAction.ADMIN_USER_REACTIVATED, AdminAuditResult.SUCCESS,
                            event.moderatorId(), user.id(),
                            AdminAuditDetails.ofModerationCase(namedCase(event), event.caseReason()));
                }
                log.info("User {} restored by moderation event {}", user.id(), event.eventId());
            } else {
                log.info("Ignoring stale UserRestored event {} for user {} (occurredAt {} < statusChangedAt {})",
                        event.eventId(), user.id(), event.occurredAt(), user.statusChangedAt());
            }
        }, () -> log.warn("UserRestored event {} for unknown auth user {}; ignoring",
                event.eventId(), event.userId()));
    }

    /**
     * The admin API lets only a SUPER_ADMIN act on a SUPER_ADMIN, and never on the last one who can sign in; a
     * moderation decision may not go around either rule. Null when the change is allowed, and for an account
     * being erased, which ignores every decision: a refusal would leave a row that names the case.
     */
    private AuthErrorCode refusalOfSuperAdminChange(AuthUser user, UUID moderatorId, boolean suspends) {
        if (!user.hasRole(RoleName.SUPER_ADMIN) || user.status().isErasureLocked()) {
            return null;
        }
        if (!actsAsSuperAdmin(moderatorId)) {
            return AuthErrorCode.FORBIDDEN;
        }
        boolean lastActive = suspends && user.status() == AuthUserStatus.ACTIVE
                && authUsers.countByRoleAndStatus(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE) <= 1;
        return lastActive ? AuthErrorCode.LAST_SUPER_ADMIN : null;
    }

    /**
     * Only auth-service knows an account's roles: the other services have applied the decision it refuses, and the
     * gateway would keep turning a SUPER_ADMIN away who is active here. In the transaction of the refusal they are
     * sent the status the account keeps.
     */
    private void takeBackSuspension(UUID userId, Instant refusedAt) {
        UUID eventId = UUID.randomUUID();
        claimEvent(eventId, UserRestoredEvent.TYPE);
        outbox.append(new UserRestoredEvent(
                eventId, UserRestoredEvent.NO_CASE, userId, null, justAfter(refusedAt)));
    }

    private void takeBackRestore(UUID userId, Instant refusedAt) {
        UUID eventId = UUID.randomUUID();
        claimEvent(eventId, UserSuspendedEvent.TYPE);
        outbox.append(new UserSuspendedEvent(
                eventId, UserRestoredEvent.NO_CASE, userId, null, justAfter(refusedAt), null));
    }

    /**
     * Services order status events by time. This one wins over the refused decision in whichever order they read the
     * two, and loses against a decision made since, which "now" would override.
     */
    private static Instant justAfter(Instant refusedAt) {
        return refusedAt.plusMillis(1);
    }

    /** The all-zero id of an explicit restore names no case. */
    private static UUID namedCase(UserRestoredEvent event) {
        return UserRestoredEvent.NO_CASE.equals(event.caseId()) ? null : event.caseId();
    }

    /**
     * An account status decided on a moderation case is an administrative action like one from the admin panel, so
     * it is in the same audit log, under the moderator who decided it and the roles their account has now. A
     * decision that names nobody (none is sent today) cannot be attributed and is only logged. When the moderator's
     * own account is being erased meanwhile, the row leaves the case out, as erasure does with the earlier ones.
     */
    private void auditDecision(AdminAuditAction action, AdminAuditResult result, UUID moderatorId, UUID targetId,
                               AdminAuditDetails details) {
        if (moderatorId == null) {
            log.warn("A moderation decision names no moderator and is not in the audit log; action={}, targetId={}",
                    action, targetId);
            return;
        }
        Optional<AuthUser> moderator = authUsers.findById(moderatorId);
        Set<String> moderatorRoles = moderator
                .map(account -> account.roles().stream().map(role -> role.name().name())
                        .collect(Collectors.toSet()))
                .orElse(Set.of());
        AdminAuditDetails kept = moderator.filter(account -> account.status().isErasureLocked()).isPresent()
                ? details.withoutCase() : details;
        adminAudit.record(action, result, moderatorId, moderatorRoles, targetId, kept.caseReason(), kept);
    }

    private boolean actsAsSuperAdmin(UUID moderatorId) {
        return moderatorId != null && authUsers.findById(moderatorId)
                .filter(moderator -> moderator.status() == AuthUserStatus.ACTIVE)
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
        // The family is the session: the access token names it, so a service can tell which session (which
        // device) a request comes from.
        IssuedAccessToken access = accessTokenIssuer.issue(user, refreshToken.tokenFamilyId());
        refreshTokens.save(refreshToken);

        return new AuthResult(user, access.token(), access.expiresAt(), rawRefreshToken, refreshExpiresAt);
    }
}
