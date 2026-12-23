import {
  ADMIN_MODERATION_ACTIONS,
  MODERATION_ACTIONS,
  UNSUPPORTED_MODERATION_ACTIONS,
  type ModerationAction,
  type ModerationTargetType,
} from './moderation';

export * from './api-error';
export * from './api-error-catalogue';
export * from './locale';
export * from './auth';
export * from './account-deletion';
export * from './parking';
export * from './municipal';
export * from './roadside';
export * from './public-explore';
export * from './parking-session-lifecycle';
export * from './media';
export * from './user';
export * from './vehicle-fit';
export * from './notification';
export * from './gamification';
export * from './moderation';
export * from './analytics';
export * from './geocoding';
export * from './destination';
export * from './saved-place';
export * from './favourite';
export * from './recent';
export * from './destination-search';
export * from './quick-action';
export * from './parked-car';
export * from './spa-telemetry';
export * from './recommendation';
export * from './admin';
export * from './waitlist';
export * from './support';

export const PRIVILEGED_ROLES = ['MODERATOR', 'ADMIN', 'SUPER_ADMIN'] as const;

export type PrivilegedRole = (typeof PRIVILEGED_ROLES)[number];

export function hasPrivilegedRole(roles: string[]): boolean {
  return roles.some((role) => PRIVILEGED_ROLES.includes(role as PrivilegedRole));
}

/** True for ADMIN or SUPER_ADMIN (platform administration). */
export function hasAdminRole(roles: string[]): boolean {
  return roles.includes('ADMIN') || roles.includes('SUPER_ADMIN');
}

export function hasSuperAdminRole(roles: string[]): boolean {
  return roles.includes('SUPER_ADMIN');
}

/**
 * The actions a caller with `roles` can resolve a moderation case with: never an unsupported
 * one, and an admin-only one only for ADMIN or SUPER_ADMIN, as moderation-service decides.
 * With `targetType`, only the actions that have an effect on that kind of case: account actions
 * for a USER case, REJECT and MARK_RISKY for a PARKING_SPOT case, APPROVE for any (a photo case
 * can only be dismissed).
 */
export function moderationActionsFor(
  roles: string[],
  targetType?: ModerationTargetType,
): ModerationAction[] {
  const admin = hasAdminRole(roles);
  return MODERATION_ACTIONS.filter(
    (action) =>
      !UNSUPPORTED_MODERATION_ACTIONS.includes(action) &&
      (admin || !ADMIN_MODERATION_ACTIONS.includes(action)) &&
      (targetType === undefined || moderationActionAppliesTo(action, targetType)),
  );
}

/** Mirrors `ModerationAction.appliesTo`: whether `action` has an effect on a `targetType` case. */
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
