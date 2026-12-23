package com.parkio.auth.application.admin;

import com.parkio.auth.application.AuthApplicationService;
import com.parkio.auth.application.event.UserRestoredEvent;
import com.parkio.auth.application.event.UserSuspendedEvent;
import com.parkio.auth.application.port.AdminAuditEventRepository;
import com.parkio.auth.application.port.AuthUserRepository;
import com.parkio.auth.application.port.InboxEventRepository;
import com.parkio.auth.application.port.OutboxEventAppender;
import com.parkio.auth.application.port.RefreshTokenRepository;
import com.parkio.auth.application.port.RoleRepository;
import com.parkio.auth.application.result.AdminAuditSummary;
import com.parkio.auth.application.result.AdminDashboardSummary;
import com.parkio.auth.application.result.AdminSecuritySummary;
import com.parkio.auth.application.result.AdminSessionSummary;
import com.parkio.auth.application.result.AdminUserDetail;
import com.parkio.auth.application.result.AdminUserSummary;
import com.parkio.auth.application.result.PageResult;
import com.parkio.auth.domain.AuthUser;
import com.parkio.auth.domain.AuthUserStatus;
import com.parkio.auth.domain.RefreshToken;
import com.parkio.auth.domain.RefreshTokenRevocationReason;
import com.parkio.auth.domain.Role;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.admin.AdminAuditEvent;
import com.parkio.auth.domain.admin.AdminAuditResult;
import com.parkio.auth.domain.event.UserSessionsRevokedEvent;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import com.parkio.auth.infrastructure.metrics.AdminMetrics;
import com.parkio.auth.infrastructure.web.CorrelationIdFilter;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

@Service
@Transactional
public class AdminApplicationService {

    private static final Logger log = LoggerFactory.getLogger(AdminApplicationService.class);

    static final String TARGET_AUTH_USER = AdminAuditTargets.AUTH_USER;
    private static final int RECENT_AUDIT_LIMIT = 10;

    private final AuthUserRepository authUsers;
    private final RefreshTokenRepository refreshTokens;
    private final RoleRepository roles;
    private final AdminAuditEventRepository auditEvents;
    private final OutboxEventAppender outbox;
    private final InboxEventRepository inbox;
    private final AuthApplicationService authService;
    private final AdminAuditRecorder audit;
    private final AdminMetrics adminMetrics;
    private final Clock clock;

    public AdminApplicationService(
            AuthUserRepository authUsers,
            RefreshTokenRepository refreshTokens,
            RoleRepository roles,
            AdminAuditEventRepository auditEvents,
            OutboxEventAppender outbox,
            InboxEventRepository inbox,
            AuthApplicationService authService,
            AdminAuditRecorder audit,
            AdminMetrics adminMetrics,
            Clock clock) {
        this.authUsers = authUsers;
        this.refreshTokens = refreshTokens;
        this.roles = roles;
        this.auditEvents = auditEvents;
        this.outbox = outbox;
        this.inbox = inbox;
        this.authService = authService;
        this.audit = audit;
        this.adminMetrics = adminMetrics;
        this.clock = clock;
    }

    @Transactional(readOnly = true)
    public AdminDashboardSummary getDashboardSummary() {
        Instant now = clock.instant();
        long total = authUsers.count();
        Map<AuthUserStatus, Long> byStatus = new EnumMap<>(AuthUserStatus.class);
        for (AuthUserStatus status : AuthUserStatus.values()) {
            byStatus.put(status, authUsers.countByStatus(status));
        }
        long verified = authUsers.countVerified();
        long unverified = authUsers.countUnverified();
        Instant todayStart = now.minus(Duration.ofDays(1));
        Instant last7Start = now.minus(Duration.ofDays(7));
        Instant last30Start = now.minus(Duration.ofDays(30));
        long today = authUsers.countCreatedSince(todayStart);
        long last7 = authUsers.countCreatedSince(last7Start);
        long last30 = authUsers.countCreatedSince(last30Start);
        // Both counts leave out accounts that are erased or being erased, so the rate does too.
        long countedForVerification = verified + unverified;
        double conversion = countedForVerification > 0 ? (double) verified / (double) countedForVerification : 0.0;
        long activeSessions = refreshTokens.countAllActive(now);
        return new AdminDashboardSummary(
                total, byStatus, verified, unverified, today, last7, last30, conversion, activeSessions);
    }

    @Transactional(readOnly = true)
    public PageResult<AdminUserSummary> listUsers(AdminUserSearchQuery query) {
        Instant now = clock.instant();
        PageResult<AuthUser> page = authUsers.search(query);
        Map<UUID, Long> activeSessions = refreshTokens.countActiveForUsers(
                page.content().stream().map(AuthUser::id).toList(), now);
        List<AdminUserSummary> content = page.content().stream()
                .map(user -> toSummary(user, activeSessions.getOrDefault(user.id(), 0L)))
                .toList();
        return new PageResult<>(content, page.page(), page.size(), page.totalElements(), page.totalPages());
    }

    @Transactional(readOnly = true)
    public AdminUserDetail getUserDetail(UUID userId) {
        Instant now = clock.instant();
        AuthUser user = requireUser(userId);
        List<AdminSessionSummary> sessions = refreshTokens.findActiveSessionsForUser(userId, now).stream()
                .map(this::toSessionSummary)
                .toList();
        List<AdminAuditSummary> recentAudit = toAuditSummaries(
                auditEvents.findRecentForTarget(TARGET_AUTH_USER, userId, RECENT_AUDIT_LIMIT));
        return new AdminUserDetail(
                toSummary(user, refreshTokens.countActiveForUser(userId, now)), sessions, recentAudit);
    }

    @Transactional(readOnly = true)
    public List<AdminSessionSummary> listSessions(UUID actorId, Set<String> actorRoles, UUID targetId) {
        AdminAuthority.requireAdmin(actorRoles);
        requireUser(targetId);
        Instant now = clock.instant();
        return refreshTokens.findActiveSessionsForUser(targetId, now).stream()
                .map(this::toSessionSummary)
                .toList();
    }

    public void suspendUser(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        ensureReasonFits(reason);
        // A suspension may take the last active SUPER_ADMIN, so it takes the same lock as every other change of
        // that population, before the user lock: two super admins suspending each other at once must not both
        // pass the count below.
        requireRoleForUpdate(RoleName.SUPER_ADMIN);
        AuthUser target = requireUserForUpdate(targetId);
        ensureCanManageTarget(actorRoles, target);
        ensureNotErasureLocked(target);
        if (target.id().equals(actorId)) {
            // Nothing in the admin API could undo it: a suspended admin cannot sign in to reactivate themselves.
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "Cannot suspend your own account.");
        }
        ensureNotLastActiveSuperAdmin(target);
        if (target.status() == AuthUserStatus.SUSPENDED) {
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "User is already suspended.");
        }
        if (target.status() == AuthUserStatus.BANNED) {
            // Suspension is temporary; overwriting BANNED would let a later
            // reactivate quietly un-ban the account.
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "User is banned; suspension does not apply.");
        }
        Instant now = clock.instant();
        // D-A5: every panel suspension is its own decision, which moderation-service records as a case the user
        // can appeal; only a restore of this decision (or one that names none) lifts it.
        UUID caseId = UUID.randomUUID();
        if (!target.suspend(now, caseId)) {
            // A newer status change won; suspending now would publish an event for a change that never happened.
            throw new AuthException(AuthErrorCode.CONFLICT, "User status changed after this request.");
        }
        target.bumpSessionEpoch();
        authUsers.save(target);
        int revoked = refreshTokens.revokeAllActiveForUser(
                target.id(), RefreshTokenRevocationReason.ADMIN_REVOKED, now);
        publishSuspended(target.id(), actorId, caseId, now);
        recordSuccess(
                actorId,
                actorRoles,
                AdminAuditAction.ADMIN_USER_SUSPENDED,
                targetId,
                reason,
                AdminAuditDetails.ofRevokedSessions(revoked));
    }

    public void reactivateUser(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        ensureReasonFits(reason);
        AuthUser target = requireUser(targetId);
        ensureCanManageTarget(actorRoles, target);
        ensureNotErasureLocked(target);
        if (target.status() != AuthUserStatus.SUSPENDED) {
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "User is not suspended.");
        }
        Instant now = clock.instant();
        if (!target.restore(now)) {
            throw new AuthException(AuthErrorCode.CONFLICT, "User status changed after this request.");
        }
        authUsers.save(target);
        publishRestored(target.id(), actorId);
        recordSuccess(actorId, actorRoles, AdminAuditAction.ADMIN_USER_REACTIVATED, targetId, reason,
                AdminAuditDetails.none());
    }

    public void revokeAllSessions(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        ensureReasonFits(reason);
        AuthUser target = requireUserForUpdate(targetId);
        ensureCanManageTarget(actorRoles, target);
        Instant now = clock.instant();
        target.bumpSessionEpoch();
        authUsers.save(target);
        int revoked = refreshTokens.revokeAllActiveForUser(
                target.id(), RefreshTokenRevocationReason.ADMIN_REVOKED, now);
        outbox.append(UserSessionsRevokedEvent.everySession(
                target.id(), UserSessionsRevokedEvent.Reason.ADMIN_ENDED_ALL, now));
        recordSuccess(
                actorId,
                actorRoles,
                AdminAuditAction.ADMIN_USER_SESSIONS_REVOKED,
                targetId,
                reason,
                AdminAuditDetails.ofRevokedSessions(revoked));
    }

    /**
     * Ends one session: its whole token family, not only the token the panel listed. That token can have been
     * renewed since the list was read; ending another session of the account makes every device renew at once.
     * The session's refresh token is revoked and the account's session epoch is raised, so the ended
     * device's access token stops working too, not only when it expires. An access token is checked by its
     * account's epoch, so those of the account's other sessions stop as well; their refresh tokens stay valid,
     * and the apps renew the access token by themselves.
     */
    public void revokeSession(
            UUID actorId, Set<String> actorRoles, UUID targetId, UUID sessionId, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        ensureReasonFits(reason);
        AuthUser target = requireUserForUpdate(targetId);
        ensureCanManageTarget(actorRoles, target);
        Instant now = clock.instant();
        RefreshToken session = refreshTokens.findByIdAndUserId(sessionId, targetId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.SESSION_NOT_FOUND));
        int revoked = refreshTokens.revokeActiveFamily(
                session.tokenFamilyId(), RefreshTokenRevocationReason.ADMIN_REVOKED, now);
        if (revoked == 0) {
            throw new AuthException(AuthErrorCode.SESSION_NOT_FOUND);
        }
        target.bumpSessionEpoch();
        authUsers.save(target);
        outbox.append(UserSessionsRevokedEvent.oneSession(
                targetId, UserSessionsRevokedEvent.Reason.ADMIN_ENDED_ONE, session.tokenFamilyId(), now));
        recordSuccess(
                actorId,
                actorRoles,
                AdminAuditAction.ADMIN_SESSION_REVOKED,
                targetId,
                reason,
                AdminAuditDetails.ofSession(sessionId));
    }

    /**
     * Without a transaction of its own, so no connection is held while the mail provider is asked: the account is
     * read first, the link is stored once the provider has taken the mail, and the audit row follows it.
     */
    @Transactional(propagation = Propagation.NOT_SUPPORTED)
    public void resendVerification(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        // Before the mail goes out: a refusal afterwards could not take it back.
        ensureReasonFits(reason);
        AuthUser target = requireUser(targetId);
        ensureCanManageTarget(actorRoles, target);
        // Erasure clears emailVerified, so without this an erased row would get a link at its tombstone address.
        ensureNotErasureLocked(target);
        authService.resendVerificationForUser(target);
        recordSuccess(actorId, actorRoles, AdminAuditAction.ADMIN_VERIFICATION_RESENT, targetId, reason,
                AdminAuditDetails.none());
    }

    public void grantRole(UUID actorId, Set<String> actorRoles, UUID targetId, RoleName roleName, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        ensureReasonFits(reason);
        validateRoleChange(actorRoles, roleName, true);
        // All SUPER_ADMIN population changes take this lock before the user lock.
        // In particular, two concurrent removals must not both pass the last-admin count.
        Role role = roleName == RoleName.SUPER_ADMIN
                ? requireRoleForUpdate(roleName)
                : requireRole(roleName);
        AuthUser target = requireUserForUpdate(targetId);
        ensureCanManageTarget(actorRoles, target);
        ensureNotErasureLocked(target);
        if (target.hasRole(roleName)) {
            throw new AuthException(AuthErrorCode.CONFLICT, "User already has role " + roleName.name());
        }
        target.grantRole(role);
        target.bumpSessionEpoch();
        authUsers.save(target);
        recordSuccess(
                actorId,
                actorRoles,
                AdminAuditAction.ADMIN_USER_ROLE_GRANTED,
                targetId,
                reason,
                AdminAuditDetails.ofRole(roleName.name()));
    }

    public void revokeRole(UUID actorId, Set<String> actorRoles, UUID targetId, RoleName roleName, String reason) {
        AdminAuthority.requireAdmin(actorRoles);
        ensureReasonFits(reason);
        validateRoleChange(actorRoles, roleName, false);
        if (roleName == RoleName.USER) {
            // Every account has it: without it a signed-in user is refused by the whole app. Taking access away
            // is what suspending is for.
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION, "The USER role cannot be removed.");
        }
        if (roleName == RoleName.SUPER_ADMIN) {
            requireRoleForUpdate(roleName);
        }
        AuthUser target = requireUserForUpdate(targetId);
        ensureCanManageTarget(actorRoles, target);
        if (!target.hasRole(roleName)) {
            throw new AuthException(AuthErrorCode.CONFLICT, "User does not have role " + roleName.name());
        }
        if (roleName == RoleName.SUPER_ADMIN) {
            ensureNotLastSuperAdmin();
            ensureNotLastActiveSuperAdmin(target);
        }
        target.revokeRole(roleName);
        target.bumpSessionEpoch();
        authUsers.save(target);
        recordSuccess(
                actorId,
                actorRoles,
                AdminAuditAction.ADMIN_USER_ROLE_REVOKED,
                targetId,
                reason,
                AdminAuditDetails.ofRole(roleName.name()));
    }

    @Transactional(readOnly = true)
    public PageResult<AdminAuditSummary> listAuditEvents(AdminAuditSearchQuery query) {
        PageResult<AdminAuditEvent> page = auditEvents.search(query);
        return new PageResult<>(toAuditSummaries(page.content()),
                page.page(), page.size(), page.totalElements(), page.totalPages());
    }

    @Transactional(readOnly = true)
    public AdminSecuritySummary getSecuritySummary() {
        Instant now = clock.instant();
        return new AdminSecuritySummary(
                authUsers.countByStatus(AuthUserStatus.SUSPENDED),
                authUsers.countByStatus(AuthUserStatus.PENDING_VERIFICATION),
                refreshTokens.countAllActive(now),
                refreshTokens.countReuseDetected());
    }

    public void bootstrapSuperAdmin(String email) {
        String normalized = AuthUser.normalizeEmail(email);
        Role superAdminRole = requireRoleForUpdate(RoleName.SUPER_ADMIN);
        AuthUser existing = authUsers.findByEmail(normalized)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND, "User must exist before bootstrap."));
        AuthUser user = requireUserForUpdate(existing.id());
        // A deleted holder keeps the role but can never sign in again, so it must not stand in the way.
        long superAdminCount = authUsers.countUndeletedByRole(RoleName.SUPER_ADMIN);
        if (superAdminCount > 0) {
            if (user.hasRole(RoleName.SUPER_ADMIN)) {
                recordBootstrapSuccess(user);
                return;
            }
            throw new AuthException(AuthErrorCode.CONFLICT, "A different SUPER_ADMIN already exists.");
        }
        if (user.status() != AuthUserStatus.ACTIVE || !user.emailVerified()) {
            throw new AuthException(
                    AuthErrorCode.INVALID_ADMIN_ACTION,
                    "User must be ACTIVE and email-verified before bootstrap.");
        }
        user.grantRole(superAdminRole);
        user.bumpSessionEpoch();
        authUsers.save(user);
        recordBootstrapSuccess(user);
        log.info("Bootstrapped SUPER_ADMIN for user {}", user.id());
    }

    private AuthUser requireUser(UUID userId) {
        return authUsers.findById(userId).orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
    }

    private AuthUser requireUserForUpdate(UUID userId) {
        return authUsers.findByIdForUpdate(userId)
                .orElseThrow(() -> new AuthException(AuthErrorCode.USER_NOT_FOUND));
    }

    private Role requireRole(RoleName roleName) {
        return roles.findByName(roleName)
                .orElseThrow(() -> new AuthException(AuthErrorCode.CONFLICT, "Role not seeded: " + roleName.name()));
    }

    private Role requireRoleForUpdate(RoleName roleName) {
        return roles.findByNameForUpdate(roleName)
                .orElseThrow(() -> new AuthException(AuthErrorCode.CONFLICT, "Role not seeded: " + roleName.name()));
    }

    private void ensureCanManageTarget(Set<String> actorRoles, AuthUser target) {
        if (target.hasRole(RoleName.SUPER_ADMIN) && !AdminAuthority.isSuperAdmin(actorRoles)) {
            throw new AuthException(AuthErrorCode.FORBIDDEN, "Cannot modify SUPER_ADMIN accounts.");
        }
    }

    /**
     * Refuses actions that would give an account being erased, or already erased, a status, role or email.
     * Revoking sessions or roles stays allowed: it only takes access away.
     */
    private static void ensureNotErasureLocked(AuthUser target) {
        if (target.status().isErasureLocked()) {
            throw new AuthException(
                    AuthErrorCode.INVALID_ADMIN_ACTION, "User account is deleted or being deleted.");
        }
    }

    private void validateRoleChange(Set<String> actorRoles, RoleName roleName, boolean grant) {
        if (grant && roleName == RoleName.ADMIN && !AdminAuthority.isSuperAdmin(actorRoles)) {
            throw new AuthException(AuthErrorCode.PRIVILEGE_ESCALATION);
        }
        if (roleName == RoleName.ADMIN || roleName == RoleName.SUPER_ADMIN) {
            AdminAuthority.requireSuperAdmin(actorRoles);
        }
    }

    private void ensureNotLastSuperAdmin() {
        if (authUsers.countByRole(RoleName.SUPER_ADMIN) <= 1) {
            throw new AuthException(AuthErrorCode.LAST_SUPER_ADMIN);
        }
    }

    /** A suspended holder cannot act, so the last holder who can sign in is the one that counts. */
    private void ensureNotLastActiveSuperAdmin(AuthUser target) {
        if (target.hasRole(RoleName.SUPER_ADMIN) && target.status() == AuthUserStatus.ACTIVE
                && authUsers.countByRoleAndStatus(RoleName.SUPER_ADMIN, AuthUserStatus.ACTIVE) <= 1) {
            throw new AuthException(AuthErrorCode.LAST_SUPER_ADMIN);
        }
    }

    private void publishSuspended(UUID userId, UUID moderatorId, UUID caseId, Instant occurredAt) {
        UUID eventId = UUID.randomUUID();
        inbox.tryClaim(eventId, UserSuspendedEvent.TYPE, occurredAt);
        outbox.append(new UserSuspendedEvent(
                eventId, caseId, userId, moderatorId, occurredAt, UserSuspendedEvent.ORIGIN_ADMIN_PANEL));
    }

    private void publishRestored(UUID userId, UUID moderatorId) {
        UUID eventId = UUID.randomUUID();
        Instant occurredAt = clock.instant();
        inbox.tryClaim(eventId, UserRestoredEvent.TYPE, occurredAt);
        // A panel restore names no decision, so it lifts whatever suspension is in place (D-A5).
        outbox.append(new UserRestoredEvent(eventId, UserRestoredEvent.NO_CASE, userId, moderatorId, occurredAt));
    }

    private AdminUserSummary toSummary(AuthUser user, long activeSessionCount) {
        List<RoleName> roleNames = user.roles().stream().map(Role::name).sorted().toList();
        return new AdminUserSummary(
                user.id(),
                user.email(),
                user.status(),
                user.emailVerified(),
                roleNames,
                user.createdAt(),
                activeSessionCount);
    }

    private AdminSessionSummary toSessionSummary(RefreshToken token) {
        return new AdminSessionSummary(
                token.id(),
                token.familyStartedAt(),
                token.isRevoked(),
                token.revokedReason(),
                token.expiresAt());
    }

    /** With the addresses of the actors and targets, read at once for the whole list. */
    private List<AdminAuditSummary> toAuditSummaries(List<AdminAuditEvent> events) {
        Set<UUID> accounts = events.stream()
                .flatMap(event -> Stream.of(event.actorUserId(), event.targetResourceId()))
                .filter(Objects::nonNull)
                .collect(Collectors.toSet());
        Map<UUID, String> emails = accounts.isEmpty() ? Map.of() : authUsers.findEmails(accounts);
        return events.stream().map(event -> toAuditSummary(event, emails)).toList();
    }

    private AdminAuditSummary toAuditSummary(AdminAuditEvent event, Map<UUID, String> emails) {
        return new AdminAuditSummary(
                event.id(),
                event.occurredAt(),
                event.actorUserId(),
                event.actorRoles(),
                event.actionType(),
                event.targetResourceType(),
                event.targetResourceId(),
                event.result(),
                event.reason(),
                event.correlationId(),
                emails.get(event.actorUserId()),
                event.targetResourceId() == null ? null : emails.get(event.targetResourceId()),
                AdminAuditDetails.parse(event.metadataJson()));
    }

    /**
     * The audit column holds 512 characters: a longer reason is refused with a clear answer before anything is
     * done, instead of failing on the insert as a conflict.
     */
    private static void ensureReasonFits(String reason) {
        if (reason != null && reason.length() > AdminAuditRecorder.MAX_REASON_LENGTH) {
            throw new AuthException(AuthErrorCode.INVALID_ADMIN_ACTION,
                    "Reason must be at most " + AdminAuditRecorder.MAX_REASON_LENGTH + " characters.");
        }
    }

    private void recordSuccess(
            UUID actorId,
            Set<String> actorRoles,
            AdminAuditAction action,
            UUID targetId,
            String reason,
            AdminAuditDetails details) {
        audit.record(action, AdminAuditResult.SUCCESS, actorId, actorRoles, targetId, reason, details);
    }

    private void recordBootstrapSuccess(AuthUser user) {
        String correlationId = MDC.get(CorrelationIdFilter.MDC_KEY);
        AdminAuditEvent event = new AdminAuditEvent(
                UUID.randomUUID(),
                clock.instant(),
                user.id(),
                RoleName.SUPER_ADMIN.name(),
                AdminAuditAction.ADMIN_BOOTSTRAP_SUPER_ADMIN,
                TARGET_AUTH_USER,
                user.id(),
                AdminAuditResult.SUCCESS,
                "bootstrap",
                correlationId,
                correlationId,
                "{\"email\":\"" + user.email() + "\"}");
        auditEvents.save(event);
        adminMetrics.recordAction(AdminAuditAction.ADMIN_BOOTSTRAP_SUPER_ADMIN, AdminAuditResult.SUCCESS);
    }
}
