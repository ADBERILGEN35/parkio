import { isModerationAction, isModerationCaseReason, type CaseAboutMe } from '@parkio/types';
import type { Translator } from '@/i18n/LocaleProvider';

/**
 * What was decided, in the words of the person it is about. A decision on a shared spot names the
 * spot, and never a penalty: whether one was charged depends on whether the spot had been published.
 * A stored MARK_RISKY reads as a decision on the spot too. An item without `targetType` (an older
 * server) is a decision about the account, as before.
 */
export function decisionTitle(item: CaseAboutMe, t: Translator): string {
  const action: string = item.resolutionAction;
  if (item.targetType === 'PARKING_SPOT' && (action === 'REJECT' || action === 'MARK_RISKY')) {
    return t(`reports.spotDecision.${action}`);
  }
  // An action this build does not know (a newer server) reads as a decision, not as a key.
  return isModerationAction(action) ? t(`reports.decision.${action}`) : t('reports.decision.unknown');
}

/**
 * The reason of a decision as its subject reads it; null for a reason this build does not know.
 * ABUSE_REPORT reads as the misuse of the service: "insult or abuse" is the reporter's word.
 */
export function caseReasonLabel(reason: string, t: Translator): string | null {
  if (reason === 'ABUSE_REPORT') return t('reports.caseReason.ABUSE_REPORT');
  return isModerationCaseReason(reason) ? t(`report.${reason}`) : null;
}

export interface AppealDeadlineNote {
  readonly kind: 'until' | 'ended';
  readonly at: string;
}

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

/** The spot a decision is about, for a decision on a spot the user shared. */
export function decisionSpotId(item: CaseAboutMe): string | null {
  return item.targetType === 'PARKING_SPOT' && item.spotId ? item.spotId : null;
}
