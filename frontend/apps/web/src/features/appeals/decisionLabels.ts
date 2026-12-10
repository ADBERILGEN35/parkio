import {
  isAppealedCaseTargetType,
  isModerationAction,
  type AppealedCaseTargetType,
  type AppealStatus,
  type CaseAboutMe,
  type ParkioLocale,
} from '@parkio/types';
import type { BadgeTone } from '@parkio/ui';
import { INTL_LOCALE } from '@/i18n/config';
import { enumLabel } from '@/lib/format';

type Translate = (key: string, options?: Record<string, unknown>) => string;

export const APPEAL_STATUS_TONE: Record<AppealStatus, BadgeTone> = {
  OPEN: 'primary',
  ACCEPTED: 'success',
  REJECTED: 'neutral',
};

// The decisions on a shared spot that its owner can appeal; a stored MARK_RISKY counts as a rejection.
const SPOT_DECISIONS: ReadonlySet<string> = new Set(['REJECT', 'MARK_RISKY']);

// Reasons that read differently to the person a decision is about than to the person who reported.
const OWN_REASON_LABELS: ReadonlySet<string> = new Set(['ABUSE_REPORT']);

/**
 * What a decision is about, or null for a target this build does not know (a newer server). An item
 * without `targetType` (an older server) is a decision about the account, as before.
 */
export function decisionTarget(item: CaseAboutMe): AppealedCaseTargetType | null {
  if (item.targetType === undefined || item.targetType === null) return 'USER';
  return isAppealedCaseTargetType(item.targetType) ? item.targetType : null;
}

/**
 * What was decided, in the words of the person it is about. A decision on a shared spot names the
 * spot, and never a penalty: whether one was charged depends on whether the spot had been published.
 * A decision about a target or with an action this build does not know is said in general words.
 */
export function decisionTitle(item: CaseAboutMe, t: Translate): string {
  const target = decisionTarget(item);
  if (target === 'PARKING_SPOT') {
    return SPOT_DECISIONS.has(item.resolutionAction)
      ? t(`parking:reports.spotDecision.${item.resolutionAction}`)
      : t('parking:reports.otherDecision');
  }
  if (target === null) return t('parking:reports.otherDecision');
  // An action this build does not know (a newer server) reads as unknown, not as a key.
  return isModerationAction(item.resolutionAction)
    ? t(`parking:reports.decision.${item.resolutionAction}`)
    : enumLabel(item.resolutionAction, t);
}

export function caseReasonLabel(reason: string, t: Translate): string {
  return OWN_REASON_LABELS.has(reason)
    ? t(`parking:reports.caseReason.${reason}`)
    : enumLabel(reason, t, ['reportReason', 'enums']);
}

export type AppealDeadlineNote = { readonly kind: 'until' | 'ended'; readonly at: string };

/**
 * Until when the decision can be appealed, or that this time has passed. Nothing for a filed appeal
 * (its state says more), nor for an item without a deadline (an older server, or a decision nobody
 * can appeal).
 */
export function appealDeadlineNote(item: CaseAboutMe, now: number): AppealDeadlineNote | null {
  if (!item.appealDeadline || item.appealStatus) return null;
  const deadline = Date.parse(item.appealDeadline);
  if (Number.isNaN(deadline)) return null;
  if (item.appealable) return { kind: 'until', at: item.appealDeadline };
  return deadline <= now ? { kind: 'ended', at: item.appealDeadline } : null;
}

export function formatAppealDeadline(value: string, language: string): string {
  const locale = INTL_LOCALE[language as ParkioLocale] ?? INTL_LOCALE.tr;
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(Date.parse(value));
}
