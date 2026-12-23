package com.parkio.auth.application;

import com.parkio.auth.application.port.AdminAuditEventRepository;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.DurableErasurePutResult;
import com.parkio.auth.application.port.DurableErasureReceipt;
import com.parkio.auth.application.port.DurableErasureRecord;
import com.parkio.auth.application.port.DurableErasureRecordStore;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.PasswordHasher;
import com.parkio.auth.application.port.PasswordResetRepository;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.application.result.AccountDeletionStatusView;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.event.UserErasureAcknowledgedEvent;
import com.parkio.auth.domain.event.UserErasureRequestedEvent;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.domain.exception.LoginLockedException;
import com.parkio.auth.infrastructure.metrics.ErasureMetrics;
import com.parkio.auth.infrastructure.persistence.entity.ErasedUserTombstoneEntity;
import com.parkio.auth.infrastructure.persistence.entity.ErasureRequestEntity;
import com.parkio.auth.infrastructure.persistence.entity.ErasureServiceAckEntity;
import com.parkio.auth.infrastructure.persistence.ErasureDurableWorkerRepository;
import com.parkio.auth.infrastructure.persistence.jpa.ErasedUserTombstoneJpaRepository;
import com.parkio.auth.infrastructure.persistence.jpa.ErasureRequestJpaRepository;
import com.parkio.auth.infrastructure.persistence.jpa.ErasureServiceAckJpaRepository;
import jakarta.persistence.EntityManager;
import jakarta.persistence.EntityManagerFactory;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.orm.jpa.EntityManagerFactoryUtils;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionOperations;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class AccountErasureApplicationService {

    public static final List<String> DEFAULT_PARTICIPANTS = List.of(
            "user",
            "parking",
            "media",
            "moderation",
            "gamification",
            "notification",
            "analytics",
            "ai-validation");

    /** A deletion in one of these states is reported, never started again. */
    private static final Set<String> OPEN_OR_DONE =
            Set.of("REQUESTED", "IN_PROGRESS", "FAILED_RETRYING", "COMPLETE");

    private static final Logger log = LoggerFactory.getLogger(AccountErasureApplicationService.class);
    private static final Duration DEFAULT_WORKER_BASE_BACKOFF = Duration.ofSeconds(5);
    private static final Duration DEFAULT_WORKER_MAX_BACKOFF = Duration.ofMinutes(15);

    private final AuthUserRepository users;
    private final RefreshTokenRepository refreshTokens;
    private final PasswordResetRepository passwordResets;
    private final PasswordHasher passwordHasher;
    private final OutboxEventAppender outbox;
    private final InboxEventRepository inbox;
    private final ErasureRequestJpaRepository requests;
    private final ErasureServiceAckJpaRepository acks;
    private final ErasedUserTombstoneJpaRepository tombstones;
    private final ErasureMetrics metrics;
    private final Clock clock;
    private final boolean enabled;
    private final Set<String> participants;
    private final boolean durableRecordingEnabled;
    private final DurableErasureRecordStore durableStore;
    private final ErasureDurableWorkerRepository workerRepository;
    private final EntityManagerFactory entityManagerFactory;
    private final TransactionTemplate requiresNew;
    private final TransactionTemplate withoutTransaction;
    /**
     * Optional (CL-F15 v2): erasure removes what the login throttle keeps for the account, and the password check
     * of a deletion request runs on the account's login-throttle budget (#563). Without it the check is a plain
     * comparison.
     */
    private LoginFailureTracker loginFailures;
    private LoginThrottleKeys logKeys;
    private AdminAuditEventRepository adminAuditEvents;
    private RoleRepository roles;

    public AccountErasureApplicationService(
            AuthUserRepository users,
            RefreshTokenRepository refreshTokens,
            PasswordResetRepository passwordResets,
            PasswordHasher passwordHasher,
            OutboxEventAppender outbox,
            InboxEventRepository inbox,
            ErasureRequestJpaRepository requests,
            ErasureServiceAckJpaRepository acks,
            ErasedUserTombstoneJpaRepository tombstones,
            ErasureMetrics metrics,
            Clock clock,
            boolean enabled,
            String participantsCsv) {
        this(users, refreshTokens, passwordResets, passwordHasher, outbox, inbox,
                requests, acks, tombstones, metrics, clock, enabled, participantsCsv,
                false, (DurableErasureRecordStore) null, null, null, (PlatformTransactionManager) null);
    }

    public AccountErasureApplicationService(
            AuthUserRepository users,
            RefreshTokenRepository refreshTokens,
            PasswordResetRepository passwordResets,
            PasswordHasher passwordHasher,
            OutboxEventAppender outbox,
            InboxEventRepository inbox,
            ErasureRequestJpaRepository requests,
            ErasureServiceAckJpaRepository acks,
            ErasedUserTombstoneJpaRepository tombstones,
            ErasureMetrics metrics,
            Clock clock,
            boolean enabled,
            String participantsCsv,
            boolean durableRecordingEnabled,
            DurableErasureRecordStore durableStore,
            ErasureDurableWorkerRepository workerRepository,
            EntityManagerFactory entityManagerFactory,
            PlatformTransactionManager transactionManager) {
        this.users = users;
        this.refreshTokens = refreshTokens;
        this.passwordResets = passwordResets;
        this.passwordHasher = passwordHasher;
        this.outbox = outbox;
        this.inbox = inbox;
        this.requests = requests;
        this.acks = acks;
        this.tombstones = tombstones;
        this.metrics = metrics;
        this.clock = clock;
        this.enabled = enabled;
        this.participants = Arrays.stream(participantsCsv.split(","))
                .map(String::trim)
                .filter(s -> !s.isEmpty())
                .collect(Collectors.toUnmodifiableSet());
        this.durableRecordingEnabled = durableRecordingEnabled;
        this.durableStore = durableStore;
        this.workerRepository = workerRepository;
        this.entityManagerFactory = entityManagerFactory;
        if (transactionManager == null) {
            this.requiresNew = null;
            this.withoutTransaction = null;
        } else {
            TransactionTemplate newTx = new TransactionTemplate(transactionManager);
            newTx.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            this.requiresNew = newTx;
            TransactionTemplate suspended = new TransactionTemplate(transactionManager);
            suspended.setPropagationBehavior(TransactionDefinition.PROPAGATION_NOT_SUPPORTED);
            this.withoutTransaction = suspended;
        }
    }

    @Autowired
    public AccountErasureApplicationService(
            AuthUserRepository users,
            RefreshTokenRepository refreshTokens,
            PasswordResetRepository passwordResets,
            PasswordHasher passwordHasher,
            OutboxEventAppender outbox,
            InboxEventRepository inbox,
            ErasureRequestJpaRepository requests,
            ErasureServiceAckJpaRepository acks,
            ErasedUserTombstoneJpaRepository tombstones,
            ErasureMetrics metrics,
            Clock clock,
            @Value("${parkio.privacy.account-erasure.enabled:false}") boolean enabled,
            @Value("${parkio.privacy.account-erasure.participants:user,parking,media,moderation,gamification,notification,analytics,ai-validation}")
                    String participantsCsv,
            @Value("${parkio.privacy.account-erasure.durable-recording-enabled:false}") boolean durableRecordingEnabled,
            ObjectProvider<DurableErasureRecordStore> durableStores,
            ObjectProvider<ErasureDurableWorkerRepository> workerRepositories,
            ObjectProvider<EntityManagerFactory> entityManagerFactories,
            ObjectProvider<PlatformTransactionManager> transactionManagers) {
        this(users, refreshTokens, passwordResets, passwordHasher, outbox, inbox,
                requests, acks, tombstones, metrics, clock, enabled, participantsCsv,
                durableRecordingEnabled, durableStores.getIfAvailable(),
                workerRepositories.getIfAvailable(), entityManagerFactories.getIfAvailable(),
                transactionManagers.getIfAvailable());
    }

    @Autowired(required = false)
    void setLoginFailureTracker(LoginFailureTracker loginFailures, LoginThrottleKeys logKeys) {
        this.loginFailures = loginFailures;
        this.logKeys = logKeys;
    }

    @Autowired
    void setAdminAuditEvents(AdminAuditEventRepository adminAuditEvents) {
        this.adminAuditEvents = adminAuditEvents;
    }

    @Autowired
    void setRoles(RoleRepository roles) {
        this.roles = roles;
    }

    /** The audit log keeps that and by whom an account was suspended or restored, not on which case. */
    private void forgetModerationCases(UUID userId) {
        if (adminAuditEvents != null) {
            adminAuditEvents.forgetModerationCases(userId);
        }
    }

    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AccountDeletionStatusView requestDeletion(UUID principalUserId, String password) {
        return requestDeletion(principalUserId, password, null);
    }

    /**
     * Starts the erasure of the principal's account once its password is confirmed, or returns the status of the
     * erasure already requested. The password is checked before the transaction, so that no connection waits for
     * Redis or the hash.
     *
     * @param clientKey the gateway-resolved client of the request ({@code LoginClientKeys}); the password check is
     *     throttled for this (account, client) pair on the login throttle's budget (#563). Null or blank when
     *     unknown: the account's shared unknown-client pair is used.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public AccountDeletionStatusView requestDeletion(UUID principalUserId, String password, String clientKey) {
        if (!enabled) {
            throw new AuthException(AuthErrorCode.ACCOUNT_ERASURE_DISABLED);
        }
        if (durableRecordingEnabled && durableStore == null) {
            throw new AuthException(AuthErrorCode.DURABLE_RECORDING_UNAVAILABLE);
        }
        AuthUser proven = users.findById(principalUserId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
        verifyPassword(proven, password, clientKey, clock.instant());
        TransactionOperations transaction =
                requiresNew == null ? TransactionOperations.withoutTransaction() : requiresNew;
        // execute() returns once the transaction is committed; only then is the request answered.
        return transaction.execute(status -> {
            AuthUser user = lockForDeletion(principalUserId);
            // The password proven before the lock must still be the account's: a change or reset committed since wins.
            if (!user.passwordHash().equals(proven.passwordHash())) {
                throw new AuthException(AuthErrorCode.CONFLICT);
            }
            Optional<ErasureRequestEntity> existing = openOrDoneRequest(principalUserId);
            if (existing.isPresent()) {
                if (durableRecordingEnabled && "PENDING_DURABLE".equals(existing.get().getDurableRecordingStatus())) {
                    schedulePersistAfterCommit(existing.get().getId());
                }
                return new AccountDeletionStatusView(existing.get().getId(), publicStatus(existing.get()));
            }
            ensureDeletable(user);
            UUID requestId = begin(user);
            if (durableRecordingEnabled) {
                schedulePersistAfterCommit(requestId);
            }
            forgetLoginThrottleAfterCommit(user.email(), requestId);
            return new AccountDeletionStatusView(requestId, "IN_PROGRESS");
        });
    }

    /**
     * Starts the deletion of an account whose owner asked for it by e-mail, for an operator who has checked that
     * (docs/operations/account-deletion-by-email.md). Everything but the password check is as in
     * {@link #requestDeletion}, for an account of any status. With durable recording on, the request's record is
     * left to the retry worker of the running service: the command has no evidence store.
     *
     * @param storedEmail the address stored with the account. An id alone could be another person's by mistake, so
     *     both must name the same account. An erased account has no address any more; it only reports its deletion.
     * @param dryRun makes every check and changes nothing
     */
    @Transactional
    public OperatorDeletion requestDeletionByOperator(UUID userId, String storedEmail, boolean dryRun) {
        if (!enabled) {
            throw new AuthException(AuthErrorCode.ACCOUNT_ERASURE_DISABLED);
        }
        AuthUser user = lockForDeletion(userId);
        if (user.status() != AuthUserStatus.ERASED && !user.email().equals(AuthUser.normalizeEmail(storedEmail))) {
            throw new AuthException(AuthErrorCode.USER_NOT_FOUND);
        }
        Optional<ErasureRequestEntity> existing = openOrDoneRequest(userId);
        if (existing.isPresent()) {
            return new OperatorDeletion(existing.get().getId(), publicStatus(existing.get()), false);
        }
        ensureDeletable(user);
        if (dryRun) {
            return new OperatorDeletion(null, "NONE", false);
        }
        UUID requestId = begin(user);
        forgetLoginThrottleAfterCommit(user.email(), requestId);
        return new OperatorDeletion(requestId, "IN_PROGRESS", true);
    }

    /** {@code requestId} is null when there is no deletion: a dry run found that one could start. */
    public record OperatorDeletion(UUID requestId, String status, boolean started) {
    }

    private Optional<ErasureRequestEntity> openOrDoneRequest(UUID userId) {
        return requests.findFirstByAuthUserIdOrderByRequestedAtDesc(userId)
                .filter(request -> OPEN_OR_DONE.contains(request.getStatus()));
    }

    private void ensureDeletable(AuthUser user) {
        if (user.status().isErasureLocked()) {
            throw new AuthException(AuthErrorCode.ACCOUNT_ERASURE_IN_PROGRESS);
        }
        ensureNotLastActiveSuperAdmin(user);
    }

    /** Locks the account, ends its sessions and asks every participant to erase its share. */
    private UUID begin(AuthUser user) {
        Instant now = erasureTime();
        user.beginErasure(now);
        users.save(user);
        refreshTokens.revokeAllActiveForUser(user.id(), RefreshTokenRevocationReason.ACCOUNT_ERASURE, now);
        passwordResets.consumeActiveForUser(user.id(), now);
        tombstones.save(new ErasedUserTombstoneEntity(user.id(), now));
        UUID requestId = UUID.randomUUID();
        ErasureRequestEntity request = new ErasureRequestEntity(requestId, user.id(), "IN_PROGRESS", now);
        if (durableRecordingEnabled) {
            request.markPendingDurable();
        }
        requests.save(request);
        outbox.append(UserErasureRequestedEvent.of(requestId, user.id(), now));
        metrics.requested();
        log.info("erasure requested requestId={} service=auth status=IN_PROGRESS", requestId);
        return requestId;
    }

    /**
     * The lock of the SUPER_ADMIN role before the account's, as for a suspension or a role change: two holders who
     * delete their accounts at once must not both pass {@link #ensureNotLastActiveSuperAdmin}.
     */
    private AuthUser lockForDeletion(UUID userId) {
        if (roles != null) {
            roles.findByNameForUpdate(RoleName.SUPER_ADMIN);
        }
        return users.findByIdForUpdate(userId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
    }

    /** Without an active SUPER_ADMIN nobody could give the role to anyone in the admin panel. */
    private void ensureNotLastActiveSuperAdmin(AuthUser user) {
        if (user.hasRole(RoleName.SUPER_ADMIN) && user.status() == AuthUserStatus.ACTIVE
                && users.countByRoleAndStatus(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE) <= 1) {
            throw new AuthException(AuthErrorCode.LAST_SUPER_ADMIN);
        }
    }

    /**
     * The password check of a deletion request. With the login throttle present (#563) it runs on the account's
     * login-throttle budget, like a login and the current-password check of change-password (H-06): admission
     * claims the running waits first, a wrong password counts for this (account, client) pair and the account.
     * A wrong password is answered like change-password's ({@code CURRENT_PASSWORD_INCORRECT}: a 401 would tell a
     * signed-in client that its session ended), a throttled one like a throttled login. A right password clears
     * nothing here: a new erasure request removes all of the account's throttle state once it has committed (this
     * client's pair included), and a repeated request must not make a client known for an account pending erasure.
     */
    private void verifyPassword(AuthUser user, String password, String clientKey, Instant now) {
        if (loginFailures == null) {
            if (!passwordHasher.matches(password, user.passwordHash())) {
                throw new AuthException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
            }
            return;
        }
        String throttleClientKey = clientKey == null || clientKey.isBlank()
                ? LoginFailureTracker.UNKNOWN_CLIENT
                : clientKey;
        Duration wait = loginFailures.admit(user.email(), throttleClientKey, now);
        if (!wait.isZero()) {
            log.warn("erasure request throttled clientRef={} retryAfterSeconds={}",
                    logKeys.logPseudonym(throttleClientKey), wait.toSeconds());
            throw new LoginLockedException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT, wait);
        }
        if (!passwordHasher.matches(password, user.passwordHash())) {
            LoginFailureTracker.LoginFailureOutcome outcome =
                    loginFailures.recordFailure(user.email(), throttleClientKey, now);
            if (outcome.throttled()) {
                log.warn("erasure request throttle applied clientRef={} pairFailures={} accountFailures={} retryAt={}",
                        logKeys.logPseudonym(throttleClientKey),
                        outcome.pairFailures(),
                        outcome.accountFailures(),
                        outcome.retryAt());
                throw new LoginLockedException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT, outcome.delay());
            }
            throw new AuthException(AuthErrorCode.CURRENT_PASSWORD_INCORRECT);
        }
    }

    /**
     * Removes the login-throttle state of the account (counters and known clients, CL-F15 v2) once the
     * erasure request has committed. Registered after the durable-recording step and never throws: a
     * failing afterCommit callback would stop the callbacks registered after it. Best effort; the state
     * expires on its own (at most 14 days for known clients).
     */
    private void forgetLoginThrottleAfterCommit(String email, UUID requestId) {
        if (loginFailures == null) {
            return;
        }
        Runnable forget = () -> {
            try {
                loginFailures.forgetAccount(email);
            } catch (RuntimeException ex) {
                log.warn("erasure could not clear the login throttle state requestId={}; it expires on its own",
                        requestId);
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    forget.run();
                }
            });
        } else {
            forget.run();
        }
    }

    @Transactional(readOnly = true)
    public AccountDeletionStatusView status(UUID principalUserId) {
        if (!enabled) {
            throw new AuthException(AuthErrorCode.ACCOUNT_ERASURE_DISABLED);
        }
        return requests.findFirstByAuthUserIdOrderByRequestedAtDesc(principalUserId)
                .map(row -> new AccountDeletionStatusView(row.getId(), publicStatus(row)))
                .orElseGet(() -> new AccountDeletionStatusView(null, "NONE"));
    }

    @Transactional
    public void handleAcknowledgement(UserErasureAcknowledgedEvent event) {
        if (!inbox.tryClaim(event.eventId(), UserErasureAcknowledgedEvent.TYPE, clock.instant())) {
            return;
        }
        ErasureRequestEntity request = requests.findById(event.erasureRequestId()).orElse(null);
        if (request == null) {
            return;
        }
        String service = event.serviceName() == null ? "" : event.serviceName().trim().toLowerCase(Locale.ROOT);
        if (!participants.contains(service)) {
            log.info("erasure ack ignored requestId={} service={} status=unknown-participant",
                    event.erasureRequestId(), service);
            return;
        }
        acks.save(new ErasureServiceAckEntity(
                event.erasureRequestId(), service, event.status(), clock.instant()));
        if ("FAILED".equalsIgnoreCase(event.status())) {
            request.markFailedRetrying("PARTICIPANT_FAILED");
            requests.save(request);
            metrics.failed();
            log.info("erasure failed requestId={} service={} status=FAILED_RETRYING",
                    event.erasureRequestId(), service);
            return;
        }
        long success = acks.countByErasureRequestIdAndStatus(event.erasureRequestId(), "SUCCESS");
        if (success < participants.size()) {
            return;
        }
        if (durableRecordingEnabled) {
            // AUTHINF-09: the evidence store is read only after this ACK has committed, in a transaction of its
            // own. Read here, it would run with the consumer's transaction suspended (its connection and locks
            // held for the store's time-out), and a store failure would roll the ACK back until it dead-letters.
            completeAfterCommitWhenRecorded(event.erasureRequestId());
            return;
        }
        completeLocal(request);
    }

    /**
     * Completes the request once the ACK has committed, if the evidence store holds its record. A store failure
     * means "not ready": the ACK is kept, and the durable worker completes the request later, with its persist
     * retry when the record was never stored or with its reconcile when it was.
     */
    private void completeAfterCommitWhenRecorded(UUID requestId) {
        Runnable attempt = () -> {
            try {
                tryCompleteIfReady(requestId);
            } catch (RuntimeException ex) {
                log.warn("erasure completion deferred requestId={} service=auth cause={}",
                        requestId, ex.getClass().getSimpleName());
            }
        };
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    attempt.run();
                }
            });
        } else {
            attempt.run();
        }
    }

    public void persistDurableRecord(UUID requestId) {
        if (!durableRecordingEnabled) {
            return;
        }
        if (TransactionSynchronizationManager.isActualTransactionActive()
                && TransactionSynchronizationManager.isSynchronizationActive()) {
            schedulePersistAfterCommit(requestId);
            return;
        }
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new AuthException(
                    AuthErrorCode.DURABLE_RECORDING_UNAVAILABLE,
                    "durable persist cannot run inside an open database transaction");
        }
        persistDurableRecordNow(requestId);
    }

    @Transactional
    public int replayTombstones() {
        int replayed = 0;
        Instant now = erasureTime();
        for (ErasedUserTombstoneEntity tombstone : tombstones.findAll()) {
            AuthUser user = users.findById(tombstone.getAuthUserId()).orElse(null);
            if (user == null) {
                continue;
            }
            // A live erasure commits the tombstone and the lock together, so an unlocked account with a tombstone
            // comes from a restored backup, whatever its status was there.
            if (!user.status().isErasureLocked() || lockedWithoutRequest(user)) {
                user.beginErasure(now);
                users.save(user);
                refreshTokens.revokeAllActiveForUser(user.id(), RefreshTokenRevocationReason.ACCOUNT_ERASURE, now);
                var existing = requests.findFirstByAuthUserIdOrderByRequestedAtDesc(user.id());
                UUID requestId = existing.map(ErasureRequestEntity::getId).orElseGet(UUID::randomUUID);
                if (existing.isEmpty()) {
                    ErasureRequestEntity created = new ErasureRequestEntity(requestId, user.id(), "IN_PROGRESS", now);
                    if (durableRecordingEnabled) {
                        created.markPendingDurable();
                    }
                    requests.save(created);
                    if (durableRecordingEnabled) {
                        schedulePersistAfterCommit(requestId);
                    }
                } else if ("COMPLETE".equals(existing.get().getStatus())) {
                    completeLocal(existing.get());
                    replayed++;
                    continue;
                }
                outbox.append(UserErasureRequestedEvent.of(requestId, user.id(), now));
                replayed++;
                log.info("erasure replay requestId={} service=auth status=IN_PROGRESS", requestId);
            } else if (user.status().name().equals("ERASURE_IN_PROGRESS")) {
                completeLocalIfAcksPresent(user.id());
            }
        }
        return replayed;
    }

    /**
     * True for an account that {@code parkio_replay_erasure_tombstones} (scripts/lib/erasure-tombstones.sh) locked
     * in a restored database whose backup is older than the erasure request. A live erasure commits its lock,
     * tombstone and request together, so it never matches. The row lock makes a second replay running at the same
     * time wait, and then find the first one's request.
     */
    private boolean lockedWithoutRequest(AuthUser user) {
        if (user.status() != AuthUserStatus.ERASURE_IN_PROGRESS
                || requests.findFirstByAuthUserIdOrderByRequestedAtDesc(user.id()).isPresent()) {
            return false;
        }
        users.findByIdForUpdate(user.id());
        return requests.findFirstByAuthUserIdOrderByRequestedAtDesc(user.id()).isEmpty();
    }

    /**
     * Auth's own share of a restore replay (docs/architecture/erasure-restore-replay-contract.md):
     * brings one user of a trusted erasure set back to the erased end state in a restored database.
     * The tombstone is kept, or recreated with the original {@code erasedAt}; active refresh and
     * reset tokens are revoked; the account's login identifiers are replaced as when an erasure
     * completes. Erasure request rows and their public status are not created or changed. Idempotent.
     * Runs only inside the caller's transaction, so the caller can commit it together with auth's
     * restore ACK.
     */
    @Transactional(propagation = Propagation.MANDATORY)
    public void replayLocalErasureForRestore(UUID authUserId, Instant erasedAt) {
        Instant now = erasureTime();
        // The account row is locked before its sessions are ended, as everywhere a session starts or all of
        // them end. A refresh in flight has then committed its new token before the revocation looks for the
        // account's tokens, and neither of the two waits for a row the other holds.
        AuthUser user = users.findByIdForUpdate(authUserId).orElse(null);
        if (!tombstones.existsById(authUserId)) {
            tombstones.save(new ErasedUserTombstoneEntity(authUserId, erasedAt));
        }
        refreshTokens.revokeAllActiveForUser(authUserId, RefreshTokenRevocationReason.ACCOUNT_ERASURE, now);
        passwordResets.consumeActiveForUser(authUserId, now);
        if (user == null || user.status() == AuthUserStatus.ERASED) {
            return;
        }
        user.beginErasure(now);
        String tombstoneEmail = "erased-" + user.id() + "@invalid.localhost";
        user.finishErasure(tombstoneEmail, passwordHasher.hash(UUID.randomUUID().toString()), now);
        users.save(user);
        outbox.forgetRegistrationDetails(user.id(), tombstoneEmail);
        forgetModerationCases(user.id());
        log.info("erasure restore replay service=auth status=ERASED");
    }

    /**
     * The time a new erasure request, its tombstone and its event carry, at PostgreSQL's
     * microsecond precision. The JDBC driver rounds a nanosecond instant when it stores it, while
     * evidence format v1 truncates {@code erasedAt}; with sub-microsecond digits the after-commit
     * attempt (entity still in memory) and every later attempt (row read back) would build
     * different durable records, and a retry after a partial publication would be a conflict.
     */
    private Instant erasureTime() {
        return clock.instant().truncatedTo(ChronoUnit.MICROS);
    }

    @Transactional(readOnly = true)
    public long stuckCount(Duration sla) {
        return requests.countStuckBefore(clock.instant().minus(sla));
    }

    private void putDurable(DurableErasureRecord candidate) {
        DurableErasurePutResult result = durableStore.putIfAbsent(candidate);
        if (result.conflict()) {
            throw new AuthException(AuthErrorCode.CONFLICT, "ambiguous durable recording retry");
        }
        DurableErasureReceipt receipt = result.receipt();
        log.info("erasure durable receipt requestId={} created={} versionId={} sha256={} lock={} until={}",
                candidate.erasureRequestId(), result.created(), receipt.versionId(), receipt.sha256(),
                receipt.retentionMode(), receipt.retainUntil());
    }

    /**
     * Worker entry: persist a claimed PENDING_DURABLE row. Store I/O is outside any database
     * transaction; mutation re-enters a short TX and revalidates claim ownership.
     */
    public void processWorkerPersistClaim(
            ErasureDurableWorkerClaim claim, int maxAttempts, Duration baseBackoff, Duration maxBackoff) {
        if (workerRepository == null || durableStore == null || !durableRecordingEnabled) {
            return;
        }
        try {
            DurableErasureRecord candidate = DurableErasureRecord.of(
                    claim.requestId(), claim.authUserId(), claim.requestedAt());
            DurableEvidence evidence = readDurableEvidenceOutsideTransaction(claim.requestId());
            if (evidence.found() && !evidence.matches(claim.requestId(), claim.authUserId())) {
                scheduleWorkerRetry(
                        claim, maxAttempts, baseBackoff, maxBackoff, "DURABLE_RECORDING_CONFLICT");
                return;
            }
            if (!evidence.found()) {
                if (withoutTransaction != null) {
                    withoutTransaction.executeWithoutResult(status -> putDurable(candidate));
                } else {
                    putDurable(candidate);
                }
                evidence = readDurableEvidenceOutsideTransaction(claim.requestId());
                if (!evidence.matches(claim.requestId(), claim.authUserId())) {
                    scheduleWorkerRetry(
                            claim, maxAttempts, baseBackoff, maxBackoff, "DURABLE_RECORDING_CONFLICT");
                    return;
                }
            }
            int marked = workerRepository.markDurablyRecordedIfClaimed(
                    claim.requestId(), claim.claimToken(), clock.instant());
            if (marked == 0) {
                // Another path may already have marked DURABLY_RECORDED; still try COMPLETE.
                if (workerRepository.claimStillActive(
                        claim.requestId(), claim.claimToken(), clock.instant())) {
                    tryCompleteIfReady(claim.requestId());
                    workerRepository.releaseClaim(
                            claim.requestId(), claim.claimToken(), clock.instant());
                }
                return;
            }
            tryCompleteIfReady(claim.requestId());
        } catch (RuntimeException ex) {
            log.warn("durable persist worker failed requestId={}", claim.requestId(), ex);
            scheduleWorkerRetry(claim, maxAttempts, baseBackoff, maxBackoff, "DURABLE_PERSIST_FAILED");
        }
    }

    public void processWorkerReconcileClaim(ErasureDurableWorkerClaim claim) {
        if (workerRepository == null || !durableRecordingEnabled || requiresNew == null) {
            return;
        }
        DurableEvidence evidence = readDurableEvidenceOutsideTransaction(claim.requestId());
        if (!evidence.matches(claim.requestId(), claim.authUserId())) {
            workerRepository.releaseClaim(claim.requestId(), claim.claimToken(), clock.instant());
            return;
        }
        requiresNew.executeWithoutResult(tx -> {
            detachCachedErasureRows();
            ErasureRequestEntity request = requests.findById(claim.requestId()).orElse(null);
            if (request == null
                    || !claim.requestId().equals(request.getId())
                    || !claim.authUserId().equals(request.getAuthUserId())
                    || "COMPLETE".equals(request.getStatus())) {
                return;
            }
            Instant requestedAt = request.getRequestedAt();
            detachCachedErasureRows();
            Instant now = clock.instant();
            if (!workerRepository.claimStillActive(claim.requestId(), claim.claimToken(), now)) {
                return;
            }
            long success = acks.countByErasureRequestIdAndStatus(claim.requestId(), "SUCCESS");
            if (success < participants.size()) {
                workerRepository.releaseClaim(claim.requestId(), claim.claimToken(), clock.instant());
                return;
            }
            AuthUser user = users.findById(claim.authUserId()).orElse(null);
            if (user != null && !claim.authUserId().equals(user.id())) {
                tx.setRollbackOnly();
                return;
            }
            Instant mutationTime = clock.instant();
            int completed = workerRepository.markCompleteIfClaimed(
                    claim.requestId(), claim.claimToken(), mutationTime, mutationTime);
            if (completed == 0) {
                tx.setRollbackOnly();
                return;
            }
            if (user != null) {
                String tombstoneEmail = "erased-" + user.id() + "@invalid.localhost";
                String replacementHash = passwordHasher.hash(UUID.randomUUID().toString());
                user.finishErasure(tombstoneEmail, replacementHash, mutationTime);
                users.save(user);
                outbox.forgetRegistrationDetails(user.id(), tombstoneEmail);
                forgetModerationCases(user.id());
            }
            metrics.completed(Duration.between(requestedAt, mutationTime));
            log.info("erasure completed requestId={} service=auth status=COMPLETE", claim.requestId());
        });
    }

    private void persistDurableRecordNow(UUID requestId) {
        if (durableStore == null) {
            throw new AuthException(AuthErrorCode.DURABLE_RECORDING_UNAVAILABLE);
        }
        ErasureRequestEntity request = requests.findById(requestId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
        DurableErasureRecord candidate = DurableErasureRecord.of(
                request.getId(), request.getAuthUserId(), request.getRequestedAt());
        DurableEvidence existing = readDurableEvidenceOutsideTransaction(requestId);
        if (existing.found() && !existing.matches(request.getId(), request.getAuthUserId())) {
            throw new AuthException(AuthErrorCode.CONFLICT, "ambiguous durable recording retry");
        }
        if (!existing.found()) {
            if (withoutTransaction != null) {
                withoutTransaction.executeWithoutResult(status -> putDurable(candidate));
            } else {
                putDurable(candidate);
            }
            DurableEvidence afterPut = readDurableEvidenceOutsideTransaction(requestId);
            if (!afterPut.matches(request.getId(), request.getAuthUserId())) {
                throw new AuthException(AuthErrorCode.CONFLICT, "ambiguous durable recording retry");
            }
        }
        markDurablyRecorded(requestId);
        tryCompleteIfReady(requestId);
    }

    private void schedulePersistAfterCommit(UUID requestId) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    try {
                        persistDurableRecordNow(requestId);
                    } catch (RuntimeException ex) {
                        // The auth transaction has already committed. Keep the public
                        // response truthful: the request is accepted, but recording
                        // remains pending and must be retried independently.
                        log.error("post-commit durable recording failed requestId={}", requestId, ex);
                        schedulePostCommitPersistFailure(requestId);
                    }
                }
            });
        } else if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new AuthException(
                    AuthErrorCode.DURABLE_RECORDING_UNAVAILABLE,
                    "durable persist cannot run inside an open database transaction");
        } else {
            persistDurableRecordNow(requestId);
        }
    }

    private void markDurablyRecorded(UUID requestId) {
        Runnable update = () -> {
            detachCachedErasureRows();
            ErasureRequestEntity request = requests.findById(requestId)
                    .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
            if ("COMPLETE".equals(request.getStatus())) {
                return;
            }
            request.markDurablyRecorded();
            request.clearDurableRetryDelay();
            requests.save(request);
        };
        if (requiresNew != null) {
            requiresNew.executeWithoutResult(status -> update.run());
        } else {
            update.run();
        }
    }

    private void tryCompleteIfReady(UUID requestId) {
        DurableEvidence evidence = durableRecordingEnabled
                ? readDurableEvidenceOutsideTransaction(requestId)
                : DurableEvidence.notRequired();
        Runnable work = () -> {
            detachCachedErasureRows();
            ErasureRequestEntity request = requests.findById(requestId).orElse(null);
            if (request == null || "COMPLETE".equals(request.getStatus())) {
                return;
            }
            long success = acks.countByErasureRequestIdAndStatus(requestId, "SUCCESS");
            if (success < participants.size()) {
                return;
            }
            if (durableRecordingEnabled
                    && !evidence.matches(request.getId(), request.getAuthUserId())) {
                return;
            }
            completeLocalWithVerifiedEvidence(request);
        };
        // afterCommit may still expose the completed transaction on this thread.
        // Always use a fresh transaction so COMPLETE is committed after a retry.
        if (requiresNew != null) {
            requiresNew.executeWithoutResult(status -> work.run());
        } else {
            work.run();
        }
    }

    private void completeLocalIfAcksPresent(UUID authUserId) {
        requests.findFirstByAuthUserIdOrderByRequestedAtDesc(authUserId).ifPresent(request -> {
            long success = acks.countByErasureRequestIdAndStatus(request.getId(), "SUCCESS");
            if (success >= participants.size()) {
                completeLocal(request);
            }
        });
    }

    private void schedulePostCommitPersistFailure(UUID requestId) {
        if (workerRepository == null || !durableRecordingEnabled) {
            return;
        }
        Instant next = DurableErasureRetryBackoff.nextAttemptAfter(
                clock.instant(), 0, DEFAULT_WORKER_BASE_BACKOFF, DEFAULT_WORKER_MAX_BACKOFF);
        workerRepository.scheduleInitialPersistRetry(requestId, next, "DURABLE_PERSIST_FAILED");
    }

    private void scheduleWorkerRetry(
            ErasureDurableWorkerClaim claim,
            int maxAttempts,
            Duration baseBackoff,
            Duration maxBackoff,
            String errorCode) {
        ErasureRequestEntity row = requests.findById(claim.requestId()).orElse(null);
        int currentAttempts = row == null ? 0 : row.getDurableRetryAttemptCount();
        int nextAttempts = currentAttempts + 1;
        // Cap exponential backoff; never abandon the pending erasure row.
        int backoffSteps = Math.min(nextAttempts, Math.max(1, maxAttempts));
        Instant nextAt = DurableErasureRetryBackoff.nextAttemptAfter(
                clock.instant(), backoffSteps, baseBackoff, maxBackoff);
        workerRepository.recordRetryScheduled(
                claim.requestId(),
                claim.claimToken(),
                clock.instant(),
                nextAttempts,
                nextAt,
                errorCode);
    }

    private boolean claimStillHeld(ErasureRequestEntity request, ErasureDurableWorkerClaim claim) {
        Instant now = clock.instant();
        return claim.claimToken().equals(request.getDurableWorkerClaimToken())
                && request.getDurableWorkerClaimExpiresAt() != null
                && request.getDurableWorkerClaimExpiresAt().isAfter(now);
    }

    /**
     * Completes only after durable evidence has already been verified outside a database
     * transaction (or durable recording is disabled).
     */
    private void completeLocal(ErasureRequestEntity request) {
        if ("COMPLETE".equals(request.getStatus())) {
            return;
        }
        if (durableRecordingEnabled) {
            DurableEvidence evidence = readDurableEvidenceOutsideTransaction(request.getId());
            if (!evidence.matches(request.getId(), request.getAuthUserId())) {
                return;
            }
        }
        completeLocalWithVerifiedEvidence(request);
    }

    private void completeLocalWithVerifiedEvidence(ErasureRequestEntity request) {
        if ("COMPLETE".equals(request.getStatus())) {
            return;
        }
        if (durableRecordingEnabled && !"DURABLY_RECORDED".equals(request.getDurableRecordingStatus())) {
            request.markDurablyRecorded();
            request.clearDurableRetryDelay();
        }
        Instant now = clock.instant();
        AuthUser user = users.findById(request.getAuthUserId()).orElse(null);
        if (user != null) {
            String tombstoneEmail = "erased-" + user.id() + "@invalid.localhost";
            String replacementHash = passwordHasher.hash(UUID.randomUUID().toString());
            user.finishErasure(tombstoneEmail, replacementHash, now);
            users.save(user);
            // AUTHINF-11: the stored registration event keeps no address or name either.
            outbox.forgetRegistrationDetails(user.id(), tombstoneEmail);
            forgetModerationCases(user.id());
        }
        request.markComplete(now);
        requests.save(request);
        metrics.completed(Duration.between(request.getRequestedAt(), now));
        log.info("erasure completed requestId={} service=auth status=COMPLETE", request.getId());
    }

    private void detachCachedErasureRows() {
        if (entityManagerFactory == null) {
            return;
        }
        EntityManager em = EntityManagerFactoryUtils.getTransactionalEntityManager(entityManagerFactory);
        if (em != null) {
            em.clear();
        }
    }

    private DurableEvidence readDurableEvidenceOutsideTransaction(UUID requestId) {
        if (!durableRecordingEnabled) {
            return DurableEvidence.notRequired();
        }
        if (durableStore == null) {
            return DurableEvidence.missing();
        }
        if (withoutTransaction != null) {
            return withoutTransaction.execute(status -> loadDurableEvidence(requestId));
        }
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new AuthException(
                    AuthErrorCode.DURABLE_RECORDING_UNAVAILABLE,
                    "durable store read cannot run inside an open database transaction");
        }
        return loadDurableEvidence(requestId);
    }

    private DurableEvidence loadDurableEvidence(UUID requestId) {
        return durableStore
                .findByRequestId(requestId)
                .map(DurableEvidence::found)
                .orElseGet(DurableEvidence::missing);
    }

    private record DurableEvidence(boolean required, DurableErasureRecord record) {
        static DurableEvidence notRequired() {
            return new DurableEvidence(false, null);
        }

        static DurableEvidence missing() {
            return new DurableEvidence(true, null);
        }

        static DurableEvidence found(DurableErasureRecord record) {
            return new DurableEvidence(true, record);
        }

        boolean found() {
            return record != null;
        }

        boolean matches(UUID requestId, UUID authUserId) {
            if (!required) {
                return true;
            }
            return record != null
                    && record.erasureRequestId().equals(requestId)
                    && record.authUserId().equals(authUserId);
        }
    }

    private static String publicStatus(ErasureRequestEntity row) {
        return switch (row.getStatus()) {
            case "REQUESTED", "IN_PROGRESS" -> "IN_PROGRESS";
            case "COMPLETE" -> "COMPLETE";
            case "FAILED_RETRYING" -> "FAILED_RETRYING";
            default -> "IN_PROGRESS";
        };
    }
}
