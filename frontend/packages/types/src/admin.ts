import type { AuthRoleName, AuthUserStatus } from './auth';

export type AdminRoleName = AuthRoleName;

/**
 * Mirrors auth-service `AdminAuditAction`. `frontend/scripts/contracts/enum-labels.mjs` checks that
 * this list and the enum name the same constants, each with an admin label.
 */
export const ADMIN_AUDIT_ACTIONS = [
  'ADMIN_USER_SUSPENDED',
  'ADMIN_USER_REACTIVATED',
  'ADMIN_USER_SESSIONS_REVOKED',
  'ADMIN_USER_ROLE_GRANTED',
  'ADMIN_USER_ROLE_REVOKED',
  'ADMIN_VERIFICATION_RESENT',
  'ADMIN_SESSION_REVOKED',
  'ADMIN_USER_DELETION_REQUESTED',
  'ADMIN_BOOTSTRAP_SUPER_ADMIN',
] as const;

export type AdminAuditAction = (typeof ADMIN_AUDIT_ACTIONS)[number];

export type AdminAuditResult = 'SUCCESS' | 'FAILURE';

type AdminSessionRevocationReason =
  | 'ROTATED'
  | 'LOGOUT'
  | 'REUSE_DETECTED'
  | 'EXPIRED_CLEANUP'
  | 'ADMIN_REVOKED'
  | 'PASSWORD_CHANGED';

export interface AdminDashboard {
  totalUsers: number;
  usersByStatus: Partial<Record<AuthUserStatus, number>>;
  verifiedUsers: number;
  unverifiedUsers: number;
  registrationsToday: number;
  registrationsLast7Days: number;
  registrationsLast30Days: number;
  verificationConversionRate: number;
  activeSessionCount: number;
}

export interface AdminUserSummary {
  id: string;
  email: string;
  status: AuthUserStatus;
  emailVerified: boolean;
  roles: AdminRoleName[];
  createdAt: string;
  activeSessionCount: number;
}

export interface AdminSession {
  sessionId: string;
  createdAt: string;
  revoked: boolean;
  revokedReason: AdminSessionRevocationReason | null;
  expiresAt: string;
}

/**
 * Mirrors `AdminAuditDetailsResponse`: what an audited action changed, or why it was refused. The
 * server leaves out what an action does not have. `role`, `errorCode`, `origin` and `caseReason` are
 * open strings: show a value this build does not know generically.
 */
export interface AdminAuditDetails {
  /** The role a role change gave or took. */
  role?: string | null;
  /** How many sessions a suspension or "end all sessions" ended. */
  revokedCount?: number | null;
  /** The one session that was ended. */
  sessionId?: string | null;
  /** The error code a refused action was answered with. */
  errorCode?: string | null;
  /** `MODERATION` for a decision made on a moderation case; absent for the admin panel. */
  origin?: string | null;
  caseId?: string | null;
  /** Why that case was opened: read it with `isModerationCaseReason`. */
  caseReason?: string | null;
}

export interface AdminAuditEvent {
  id: string;
  occurredAt: string;
  actorUserId: string;
  actorRoles: string;
  actionType: AdminAuditAction;
  targetResourceType: string;
  targetResourceId: string | null;
  result: AdminAuditResult;
  reason: string | null;
  correlationId: string | null;
  /**
   * The accounts' current addresses. Null for an account that is erased, being erased or unknown;
   * these and `details` are absent from an older server.
   */
  actorEmail?: string | null;
  targetEmail?: string | null;
  details?: AdminAuditDetails | null;
}

export interface AdminUserDetail {
  user: AdminUserSummary;
  sessions: AdminSession[];
  recentAuditEvents: AdminAuditEvent[];
}

export interface AdminPage<T> {
  content: T[];
  page: number;
  size: number;
  totalElements: number;
  totalPages: number;
}

export interface AdminSecuritySummary {
  suspendedUsers: number;
  pendingVerificationUsers: number;
  activeSessionCount: number;
  reuseDetectedSessionCount: number;
}

export interface AdminUserListParams {
  q?: string;
  email?: string;
  userId?: string;
  status?: AuthUserStatus;
  emailVerified?: boolean;
  role?: AdminRoleName;
  createdFrom?: string;
  createdTo?: string;
  page?: number;
  size?: number;
  sort?: string;
}

export interface AdminAuditListParams {
  actorUserId?: string;
  targetResourceId?: string;
  actionType?: AdminAuditAction;
  result?: AdminAuditResult;
  occurredFrom?: string;
  occurredTo?: string;
  /** Exact correlation id (the `traceId` of the request that wrote the event). */
  correlationId?: string;
  page?: number;
  size?: number;
  sort?: string;
}

export interface AdminReasonBody {
  reason: string;
}

export interface AdminRoleChangeBody {
  role: AdminRoleName;
  action: 'GRANT' | 'REVOKE';
  /** Required since the audit log keeps it: a blank one is refused with 400. */
  reason: string;
}
