import { usePathname } from 'expo-router';
import { showsFloatingOfflinePill } from '@/features/auth/offlinePillPlacement';
import { OfflineBanner, type OfflineBannerPlacement } from './OfflineBanner';

/** Detail screens put their address line and their action bar where the pill floats on a tab. */
const TOP_PLACEMENT_ROUTES = /^\/(spots|facilities)\//;

export function floatingOfflinePillPlacement(pathname: string): OfflineBannerPlacement | null {
  if (!showsFloatingOfflinePill(pathname)) return null;
  return TOP_PLACEMENT_ROUTES.test(pathname) ? 'top' : 'bottom';
}

/** The app-wide "no connection" pill, placed where it covers nothing the current screen needs. */
export function FloatingOfflinePill() {
  const placement = floatingOfflinePillPlacement(usePathname() ?? '');
  return placement ? <OfflineBanner placement={placement} /> : null;
}
