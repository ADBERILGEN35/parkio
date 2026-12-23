package com.parkio.auth.domain.admin;

/**
 * Administrative action types recorded in the audit trail.
 */
public enum AdminAuditAction {
    ADMIN_USER_SUSPENDED,
    ADMIN_USER_REACTIVATED,
    ADMIN_USER_SESSIONS_REVOKED,
    ADMIN_USER_ROLE_GRANTED,
    ADMIN_USER_ROLE_REVOKED,
    ADMIN_VERIFICATION_RESENT,
    ADMIN_SESSION_REVOKED,
    /**
     * By the one-shot command for a deletion asked for by e-mail. An older auth-service or web app cannot read a
     * row with it (docs/operations/account-deletion-by-email.md, "Before the first run").
     */
    ADMIN_USER_DELETION_REQUESTED,
    ADMIN_BOOTSTRAP_SUPER_ADMIN
}
