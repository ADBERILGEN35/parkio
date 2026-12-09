/**
 * Moderation contracts — mirrors moderation-service presentation DTOs and domain
 * enums exactly. Covers user-facing reports/appeals and moderator/admin case
 * management.
 */

/** Mirrors `ModerationTargetType` — what a report/case is about. */
export const MODERATION_TARGET_TYPES = ['PARKING_SPOT', 'USER', 'MEDIA'] as const;

export type ModerationTargetType = (typeof MODERATION_TARGET_TYPES)[number];

/**
 * The `ModerationReason` values a user can report (`ModerationReason.isReportable()`) — why
 * a target is being reported. A case can also carry {@link MODERATION_CASE_REASONS}.
 */
export const MODERATION_REASONS = [
  'FAKE_PHOTO',
  'DUPLICATE_PHOTO',
  'OLD_PHOTO',
  'WRONG_LOCATION',
  'NOT_A_PARKING_SPOT',
  'ILLEGAL_OR_RISKY',
  'WRONG_VEHICLE_SIZE',
  'PRIVATE_PROPERTY',
  'SPAM_BEHAVIOR',
  'ABUSE_REPORT',
] as const;

export type ModerationReason = (typeof MODERATION_REASONS)[number];

/**
 * Mirrors every `ModerationReason` a case can carry: the reportable ones plus `AI_UNCERTAIN`,
 * which only moderation records — a spot the AI gate could not decide on, decided from the
 * spot review queue (#808). moderation-service refuses a report with `AI_UNCERTAIN`.
 */
export const MODERATION_CASE_REASONS = [...MODERATION_REASONS, 'AI_UNCERTAIN'] as const;

export type ModerationCaseReason = (typeof MODERATION_CASE_REASONS)[number];

/** Mirrors `AppealStatus` — lifecycle of an appeal. */
export const APPEAL_STATUSES = ['OPEN', 'ACCEPTED', 'REJECTED'] as const;

export type AppealStatus = (typeof APPEAL_STATUSES)[number];

/**
 * Mirrors `ModerationStatus` — lifecycle of a moderation case.
 * RESOLVED = closed with an action upheld; REJECTED = dismissed (no violation);
 * EXPIRED = closed without a decision because the spot's review ended in parking-service
 * first (#814): the case takes no decision (409 CASE_EXPIRED) and `expiryReason` says why.
 */
export const MODERATION_STATUSES = ['OPEN', 'IN_REVIEW', 'RESOLVED', 'REJECTED', 'EXPIRED'] as const;

export type ModerationStatus = (typeof MODERATION_STATUSES)[number];

/** Statuses of a case that still takes an assignment and a decision; every other one is closed. */
export const ACTIVE_MODERATION_STATUSES: readonly ModerationStatus[] = ['OPEN', 'IN_REVIEW'];

/** Whether the case is closed: decided (RESOLVED / REJECTED) or EXPIRED. */
export function isClosedModerationStatus(status: ModerationStatus): boolean {
  return !ACTIVE_MODERATION_STATUSES.includes(status);
}

/** Alias — the backend enum is named `ModerationStatus`. */
export type ModerationCaseStatus = ModerationStatus;

/** Mirrors `ModerationSeverity`. */
export const MODERATION_SEVERITIES = ['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'] as const;

export type ModerationSeverity = (typeof MODERATION_SEVERITIES)[number];

/**
 * Mirrors `ModerationAction` — the outcome applied when resolving a case.
 * APPROVE dismisses the case (status becomes REJECTED); any other action
 * upholds it (status becomes RESOLVED).
 */
export const MODERATION_ACTIONS = [
  'APPROVE',
  'REJECT',
  'MARK_FILLED',
  'MARK_RISKY',
  'REDUCE_TRUST',
  'DEDUCT_POINTS',
  'SUSPEND_USER',
  'RESTORE_USER',
] as const;

export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/**
 * Actions that need the ADMIN role — mirrors `ModerationAction.requiresAdmin()`: account
 * sanctions and trust/score overrides. moderation-service answers a moderator's request for
 * one with 403 FORBIDDEN.
 */
export const ADMIN_MODERATION_ACTIONS: readonly ModerationAction[] = [
  'REDUCE_TRUST',
  'DEDUCT_POINTS',
  'SUSPEND_USER',
  'RESTORE_USER',
];

/**
 * Actions moderation-service refuses for every role (409 INVALID_CASE_STATE): a filled spot is
 * reported through community verification and claims, not by a moderator.
 */
export const UNSUPPORTED_MODERATION_ACTIONS: readonly ModerationAction[] = ['MARK_FILLED'];

/**
 * Report description and appeal/resolution notes: moderation-service stores them in VARCHAR(1000)
 * columns, so a longer one cannot be saved.
 */
export const REPORT_DESCRIPTION_MAX_LENGTH = 1000;
export const APPEAL_NOTE_MAX_LENGTH = 1000;
export const RESOLUTION_NOTE_MAX_LENGTH = 1000;

/** Mirrors `CreateReportRequest` — the reporter is the authenticated user. */
export interface CreateReportRequest {
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationReason;
  description?: string | null;
}

/**
 * Mirrors `ReportResponse`. `caseId` is set only when the report opened (or was
 * linked to) a moderation case — "serious" reasons open one immediately. There is
 * no status field on a report itself.
 */
export interface ModerationReport {
  id: string;
  reporterUserId: string;
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationReason;
  description: string | null;
  caseId: string | null;
  createdAt: string;
}

/** Backend DTO name alias. */
export type ReportResponse = ModerationReport;

/** Mirrors `CreateAppealRequest` — the appellant is the authenticated user. */
export interface CreateAppealRequest {
  caseId: string;
  note?: string | null;
}

/** Mirrors `AppealResponse`. Resolver fields are null until a moderator resolves it. */
export interface ModerationAppeal {
  id: string;
  appealUserId: string;
  caseId: string;
  note: string | null;
  status: AppealStatus;
  resolverModeratorId: string | null;
  resolutionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

/** Backend DTO name alias. */
export type AppealResponse = ModerationAppeal;

/**
 * Mirrors `CaseAboutMeResponse` (`GET /moderation/cases/me`): a RESOLVED case that
 * targeted the caller's account. `appealable` is true until the caller appeals it;
 * `appealStatus` is null until then. The moderator and their note are not exposed.
 */
export interface CaseAboutMe {
  id: string;
  reason: ModerationCaseReason;
  resolutionAction: ModerationAction;
  resolvedAt: string;
  appealable: boolean;
  appealStatus: AppealStatus | null;
}

/**
 * Mirrors `CaseResponse` (moderator/admin only). `assignedModeratorId` is null
 * until assigned; resolution fields are null until the case is closed.
 */
export interface ModerationCase {
  id: string;
  targetType: ModerationTargetType;
  targetId: string;
  reason: ModerationCaseReason;
  severity: ModerationSeverity;
  status: ModerationStatus;
  assignedModeratorId: string | null;
  reportCount: number;
  resolutionAction: ModerationAction | null;
  resolutionNote: string | null;
  openedAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  /**
   * Set only for an EXPIRED case (#814): parking-service's reason for ending the spot's review,
   * e.g. `STALE_BEFORE_PUBLICATION`. Optional so a response from an earlier backend still parses.
   */
  expiryReason?: string | null;
}

/** Backend DTO name alias. */
export type CaseResponse = ModerationCase;

/** Mirrors `ResolveCaseRequest` — action required, note optional (max 2000). */
export interface ResolveCaseRequest {
  action: ModerationAction;
  note?: string | null;
}

/** Mirrors `ResolveAppealRequest` — accepted required, note optional (max 2000). */
export interface ResolveAppealRequest {
  accepted: boolean;
  note?: string | null;
}

/** The two outcomes of a spot review (#808) — mirrors `SpotReviewDecisionRequest.Decision`. */
export const SPOT_REVIEW_DECISIONS = ['APPROVE', 'REJECT'] as const;

export type SpotReviewDecision = (typeof SPOT_REVIEW_DECISIONS)[number];

/** Backend `@Size(max = 1000)`: the note is kept with the decision record. */
export const SPOT_REVIEW_NOTE_MAX_LENGTH = 1000;

/**
 * Mirrors `SpotReviewDecisionRequest` (`POST /moderation/spot-reviews/{spotId}/decision`).
 * APPROVE publishes the spot, REJECT rejects it. `note` is internal: it is kept with the
 * decision and not sent to the spot owner.
 */
export interface SpotReviewDecisionRequest {
  decision: SpotReviewDecision;
  note?: string | null;
}
