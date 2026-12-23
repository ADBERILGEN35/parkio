import {
  moderationActionsFor,
  type ModerationAction,
  type ModerationTargetType,
} from '@parkio/types';

/**
 * Notes on a case or an appeal decision. moderation-service stores at most 1000 characters
 * and refuses a longer note.
 */
export const DECISION_NOTE_MAX_LENGTH = 1000;

/** moderation-service's stand-in for an erased account (`AccountErasureHandler`, #908). */
export const ERASED_USER_SENTINEL = '00000000-0000-4000-8000-000000000001';

/** Another account as plain text, for copy that cannot hold a link: the erased one by name. */
export function accountText(t: (key: string) => string, userId: string): string {
  return userId === ERASED_USER_SENTINEL ? t('people.erased') : `${userId.slice(0, 8)}…`;
}

/**
 * Whether `action` has an effect on a case about `targetType`, as moderation-service decides
 * (`ModerationAction.appliesTo`): it refuses any other action with `409 INVALID_CASE_STATE`.
 * Account actions act on an account, spot decisions on a spot; a photo case can only be dismissed.
 */
export function moderationActionAppliesTo(
  action: ModerationAction,
  targetType: ModerationTargetType,
): boolean {
  switch (action) {
    case 'APPROVE':
      return true;
    case 'REJECT':
    case 'MARK_RISKY':
      return targetType === 'PARKING_SPOT';
    case 'REDUCE_TRUST':
    case 'DEDUCT_POINTS':
    case 'SUSPEND_USER':
    case 'RESTORE_USER':
      return targetType === 'USER';
    case 'MARK_FILLED':
      return false;
  }
}

/**
 * The actions the caller may choose for a case about `targetId`. An erased account can no longer be
 * suspended, restored or penalised: only the dismissal is left.
 */
export function caseActionsFor(
  roles: string[],
  targetType: ModerationTargetType,
  targetId?: string,
): ModerationAction[] {
  return moderationActionsFor(roles).filter(
    (action) =>
      moderationActionAppliesTo(action, targetType) &&
      (action === 'APPROVE' || targetId !== ERASED_USER_SENTINEL),
  );
}
