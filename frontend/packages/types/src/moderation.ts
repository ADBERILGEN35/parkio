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
 * Retired actions moderation-service refuses for every new decision (409 INVALID_CASE_STATE): a
 * filled spot is reported through community verification and claims, and a doubtful spot gets the
 * community warning, while a moderator who wants a spot gone rejects it. They stay in
 * {@link MODERATION_ACTIONS} so stored decisions still load, show and can be appealed.
 */
export const UNSUPPORTED_MODERATION_ACTIONS: readonly ModerationAction[] = ['MARK_FILLED', 'MARK_RISKY'];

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
  /**
   * State of the linked case: `"OPEN"` or `"CLOSED"`, null without a case, absent from an older
   * server. Nothing about the outcome. An open string: read it with {@link isReportCaseClosed}.
   */
  caseState?: string | null;
}

/** Whether the case a report opened is closed; false for an open case, no case or an unknown state. */
export function isReportCaseClosed(report: Pick<ModerationReport, 'caseState'>): boolean {
  return report.caseState === 'CLOSED';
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
  /**
   * The appealed decision, for staff (all optional: an older server does not send them, and each
   * is null when the case is not known): what the case was about, why, what was decided and when.
   * The three kinds are open strings, so a newer server can add values without the appeal being
   * dropped: read them with {@link isAppealedCaseTargetType}, {@link isModerationCaseReason} and
   * {@link isModerationAction}, and show a value this build does not know generically.
   */
  caseTargetType?: string | null;
  caseTargetId?: string | null;
  caseReason?: string | null;
  caseResolutionAction?: string | null;
  caseResolvedAt?: string | null;
}

/** Backend DTO name alias. */
export type AppealResponse = ModerationAppeal;

/** What an appealable decision is about: the caller's account, or the caller's spot. */
export const APPEALED_CASE_TARGET_TYPES = ['USER', 'PARKING_SPOT'] as const;

export type AppealedCaseTargetType = (typeof APPEALED_CASE_TARGET_TYPES)[number];

/** Whether `value` is a decision target this build knows. */
export function isAppealedCaseTargetType(value: unknown): value is AppealedCaseTargetType {
  return typeof value === 'string' && (APPEALED_CASE_TARGET_TYPES as readonly string[]).includes(value);
}

/** Whether `value` is a case reason this build knows. */
export function isModerationCaseReason(value: unknown): value is ModerationCaseReason {
  return typeof value === 'string' && (MODERATION_CASE_REASONS as readonly string[]).includes(value);
}

/** Whether `value` is a moderation action this build knows. */
export function isModerationAction(value: unknown): value is ModerationAction {
  return typeof value === 'string' && (MODERATION_ACTIONS as readonly string[]).includes(value);
}

/**
 * Mirrors `CaseAboutMeResponse` (`GET /moderation/cases/me`): a RESOLVED case about the caller's
 * account, or a rejection of a spot the caller owns. `appealable` is true while the caller can
 * still appeal it (once, until `appealDeadline`); `appealStatus` is null until they appeal. The
 * moderator and their note are not exposed. `targetType`, `spotId` and `appealDeadline` are
 * optional: an older server does not send them, and its cases are all about the account.
 */
export interface CaseAboutMe {
  id: string;
  reason: ModerationCaseReason;
  resolutionAction: ModerationAction;
  resolvedAt: string;
  appealable: boolean;
  appealStatus: AppealStatus | null;
  /** An open string (today `USER` or `PARKING_SPOT`): read it with {@link isAppealedCaseTargetType}. */
  targetType?: string | null;
  /** The rejected spot for a spot decision; null for a decision about the account. */
  spotId?: string | null;
  /** Until when an appeal is accepted; null when the decision cannot be appealed. */
  appealDeadline?: string | null;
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
  /**
   * For a case about a spot that ended in parking-service while it was published: when it ended.
   * The case stays open and decidable. Null otherwise; optional for an older server.
   */
  spotEndedAt?: string | null;
  /**
   * How that spot ended: today `EXPIRED`, `FILLED`, `CLAIMED` or parking-service's expiry reason.
   * An open string: show a value this build does not know as a generic "the spot has ended".
   */
  spotEndReason?: string | null;
  /**
   * True for a spot case whose approval came too late: the spot's time to publish had run out, so it
   * was not published. Absent from an older server.
   */
  approvalTooLate?: boolean;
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

/** Mirrors `OpenSharerCaseRequest`: why a case about the person who shared a spot is opened. */
export interface OpenSharerCaseRequest {
  reason: ModerationReason;
}

/**
 * Mirrors `SharerCaseLinkResponse`: a step from a spot to a case about the person who shared it.
 * `caseId` is the case about the account, `originCaseId` the spot's own case (null when the step was
 * taken in the review queue). Whose account it is stands in the case, not here.
 */
export interface SharerCaseLink {
  caseId: string;
  originCaseId: string | null;
  parkingSpotId: string;
  reason: ModerationReason;
  openedBy: string;
  openedAt: string;
}
