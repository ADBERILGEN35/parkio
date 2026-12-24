package com.parkio.auth.application.admin;

import com.parkio.auth.application.port.EmailDeliveryFailure;
import com.parkio.auth.domain.RoleName;
import com.parkio.auth.domain.admin.AdminAuditAction;
import com.parkio.auth.domain.exception.AuthErrorCode;
import com.parkio.auth.domain.exception.AuthException;
import java.util.Set;
import java.util.UUID;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.orm.ObjectOptimisticLockingFailureException;
import org.springframework.stereotype.Service;

/**
 * The admin panel's changes to accounts, with the refused ones in the audit log too. {@link
 * AdminApplicationService} records an action that succeeded in the action's own transaction (the resend of a
 * verification mail has none, its row follows the mail); when it refuses or fails, that transaction is gone, so
 * the {@code FAILURE} row is written here afterwards, in a new one, with the error code the caller gets.
 *
 * <p>Not transactional on purpose: the action must have rolled back, and released its locks and its connection,
 * before the row is written. Only a caller with an admin role is recorded, so nobody else can grow the log. The
 * caller always gets the action's own error, also when the row cannot be written.
 */
@Service
public class AuditedAdminActions {

    private static final Logger log = LoggerFactory.getLogger(AuditedAdminActions.class);

    private final AdminApplicationService admin;
    private final AdminAuditRecorder audit;

    public AuditedAdminActions(AdminApplicationService admin, AdminAuditRecorder audit) {
        this.admin = admin;
        this.audit = audit;
    }

    public void suspendUser(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_USER_SUSPENDED, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.none()), () -> admin.suspendUser(actorId, actorRoles, targetId, reason));
    }

    public void reactivateUser(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_USER_REACTIVATED, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.none()), () -> admin.reactivateUser(actorId, actorRoles, targetId, reason));
    }

    public void revokeAllSessions(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_USER_SESSIONS_REVOKED, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.none()), () -> admin.revokeAllSessions(actorId, actorRoles, targetId, reason));
    }

    public void revokeSession(UUID actorId, Set<String> actorRoles, UUID targetId, UUID sessionId, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_SESSION_REVOKED, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.ofSession(sessionId)),
                () -> admin.revokeSession(actorId, actorRoles, targetId, sessionId, reason));
    }

    public void resendVerification(UUID actorId, Set<String> actorRoles, UUID targetId, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_VERIFICATION_RESENT, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.none()), () -> admin.resendVerification(actorId, actorRoles, targetId, reason));
    }

    public void grantRole(UUID actorId, Set<String> actorRoles, UUID targetId, RoleName role, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_USER_ROLE_GRANTED, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.ofRole(role.name())),
                () -> admin.grantRole(actorId, actorRoles, targetId, role, reason));
    }

    public void revokeRole(UUID actorId, Set<String> actorRoles, UUID targetId, RoleName role, String reason) {
        run(new Attempt(AdminAuditAction.ADMIN_USER_ROLE_REVOKED, actorId, actorRoles, targetId, reason,
                AdminAuditDetails.ofRole(role.name())),
                () -> admin.revokeRole(actorId, actorRoles, targetId, role, reason));
    }

    private record Attempt(AdminAuditAction action, UUID actorId, Set<String> actorRoles, UUID targetId,
                           String reason, AdminAuditDetails details) {
    }

    private void run(Attempt attempt, Runnable action) {
        try {
            action.run();
        } catch (RuntimeException ex) {
            recordFailure(attempt, ex);
            throw ex;
        }
    }

    private void recordFailure(Attempt attempt, RuntimeException cause) {
        if (!AdminAuthority.isAdmin(attempt.actorRoles())) {
            return;
        }
        try {
            audit.recordFailure(attempt.action(), attempt.actorId(), attempt.actorRoles(), attempt.targetId(),
                    attempt.reason(), attempt.details().withErrorCode(errorCodeOf(cause)));
        } catch (RuntimeException ex) {
            log.error("A failed admin action is missing from the audit log; action={}, actorId={}, targetId={}, cause={}",
                    attempt.action(), attempt.actorId(), attempt.targetId(), ex.getClass().getSimpleName());
        }
    }

    /** The code the caller is answered with (GlobalExceptionHandler). */
    private static String errorCodeOf(RuntimeException ex) {
        if (ex instanceof AuthException refused) {
            return refused.errorCode().name();
        }
        if (ex instanceof ObjectOptimisticLockingFailureException || ex instanceof DataIntegrityViolationException) {
            return AuthErrorCode.CONFLICT.name();
        }
        if (ex instanceof EmailDeliveryFailure) {
            return AuthErrorCode.EMAIL_DELIVERY_UNAVAILABLE.name();
        }
        return "INTERNAL_ERROR";
    }
}
