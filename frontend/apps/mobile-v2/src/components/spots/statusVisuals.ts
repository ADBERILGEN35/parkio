import type { MaterialCommunityIcons } from '@expo/vector-icons';
import { isCommunityWarning } from '@parkio/types';
import type { CommunityWarning, ParkingStatus, PublicSpot } from '@parkio/types';
import type { Theme } from '@/theme/tokens';

type IconName = keyof typeof MaterialCommunityIcons.glyphMap;

export interface StatusVisual {
  icon: IconName;
  /** Foreground (icon + label). */
  fg: string;
  /** Soft badge tint (10% fills per the pen conventions). */
  bg: string;
}

/**
 * Centralized status → icon/color mapping (brief §7.3). Status is never
 * color-only: every use pairs the icon with the localized label
 * (`t('status.<STATUS>')`).
 */
export function statusVisual(status: ParkingStatus, theme: Theme): StatusVisual {
  const dark = theme.mode === 'dark';
  const c = theme.colors;
  switch (status) {
    case 'ACTIVE':
      return { icon: 'check-circle-outline', fg: c.primaryInk, bg: dark ? '#0066FF29' : '#0050CB1A' };
    case 'VERIFIED':
      return { icon: 'check-decagram-outline', fg: c.secondary, bg: dark ? '#0F2A1F' : '#006C491A' };
    case 'PENDING_REVIEW':
      return { icon: 'timer-sand', fg: c.tertiary, bg: dark ? '#2A1F0A' : '#7F4F001A' };
    case 'SUSPICIOUS':
      return { icon: 'alert-outline', fg: c.tertiary, bg: dark ? '#2A1F0A' : '#7F4F001A' };
    case 'PENDING_VALIDATION':
      return {
        icon: 'timer-sand-empty',
        fg: c.onSurfaceVariant,
        bg: dark ? '#FFFFFF14' : '#4246561A',
      };
    case 'FILLED':
      return {
        icon: 'cancel',
        fg: c.onSurfaceVariant,
        bg: dark ? '#FFFFFF14' : '#E5EEFF',
      };
    case 'EXPIRED':
      // Neutral like FILLED: a published spot whose time ran out is a normal end, not a refusal.
      return {
        icon: 'timer-off-outline',
        fg: c.onSurfaceVariant,
        bg: dark ? '#FFFFFF14' : '#E5EEFF',
      };
    case 'REJECTED':
      return { icon: 'close-circle-outline', fg: c.error, bg: dark ? '#3A0E0C' : '#BA1A1A1A' };
    case 'REVIEW_FAILED':
      // Distinct from REJECTED: the platform failed to review, the owner did nothing wrong.
      return { icon: 'alert-circle-outline', fg: c.error, bg: dark ? '#3A0E0C' : '#BA1A1A1A' };
    default:
      return unknownStatusVisual(status, theme);
  }
}

/** A status the server learned after this app was built. `never`: each known one has its case above. */
function unknownStatusVisual(_status: never, theme: Theme): StatusVisual {
  return {
    icon: 'help-circle-outline',
    fg: theme.colors.onSurfaceVariant,
    bg: theme.mode === 'dark' ? '#FFFFFF14' : '#E5EEFF',
  };
}

/** Marker/ring tone for map + cards; live statuses track freshness separately. */
export function isLiveStatus(status: ParkingStatus): boolean {
  return status === 'ACTIVE' || status === 'VERIFIED';
}

/**
 * The doubt one other driver reported about a listed spot (a second report removes it), or null:
 * none, a value this build does not know, or an older server.
 */
export function spotCommunityWarning(
  spot: Pick<PublicSpot, 'communityWarning'>,
): CommunityWarning | null {
  return isCommunityWarning(spot.communityWarning) ? spot.communityWarning : null;
}

/**
 * Listed for other drivers, with its lifetime running: a live spot, or a suspicious one the server
 * still lists because only one driver reported it (it then says so with a warning). A suspicious
 * spot without a warning stays closed, as an older server hides it.
 */
export function isOpenSpot(spot: Pick<PublicSpot, 'status' | 'communityWarning'>): boolean {
  return (
    isLiveStatus(spot.status) ||
    (spot.status === 'SUSPICIOUS' && spotCommunityWarning(spot) !== null)
  );
}

/**
 * The spot as it stands at `serverMs`: its time can run out between two answers of the server, and
 * without a network no answer comes. From then on it is an ended one, not an open one with 00:00.
 */
export function spotAt<T extends PublicSpot>(spot: T, serverMs: number): T {
  if (!isOpenSpot(spot) || !spot.expiresAt) return spot;
  const expires = Date.parse(spot.expiresAt);
  return Number.isFinite(expires) && expires <= serverMs
    ? { ...spot, status: 'EXPIRED', communityWarning: null }
    : spot;
}
