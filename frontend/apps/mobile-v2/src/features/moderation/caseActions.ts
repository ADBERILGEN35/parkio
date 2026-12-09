import { moderationActionsFor, type ModerationAction, type ModerationTargetType } from '@parkio/types';

/** moderation-service stores at most this many characters of an appeal or resolution note. */
export const MODERATION_NOTE_MAX_LENGTH = 1000;

/**
 * Whether an action has an effect on a case about `targetType`, mirroring moderation-service's
 * `ModerationAction.appliesTo`: the service refuses any other pair with 409 INVALID_CASE_STATE.
 * APPROVE dismisses any case; spot decisions act only on a spot, account actions only on an
 * account, and nothing acts on a photo's rejection.
 */
export function actionAppliesTo(action: ModerationAction, targetType: ModerationTargetType): boolean {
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

/** The actions this caller may apply to a case about `targetType`. */
export function caseActionsFor(roles: string[], targetType: ModerationTargetType): ModerationAction[] {
  return moderationActionsFor(roles).filter((action) => actionAppliesTo(action, targetType));
}
