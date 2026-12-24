import type { ThemeColors, ThemeMode } from '@/theme/tokens';
import type { MunicipalOccupancyState } from './occupancyState';

/**
 * Text and fill of the occupancy badge of a municipal facility. The light theme's amber fill is
 * dark, so its "out of date" text is white: the amber text token on it was close to unreadable.
 */
export function occupancyBadgeColors(
  state: MunicipalOccupancyState,
  colors: ThemeColors,
  mode: ThemeMode,
): { fg: string; bg: string } {
  switch (state) {
    case 'live':
    case 'aging':
      return { fg: colors.secondary, bg: colors.secondaryContainer };
    case 'stale_live':
      return { fg: mode === 'light' ? colors.onPrimary : colors.tertiary, bg: colors.tertiaryContainer };
    case 'full':
    case 'closed':
    case 'out_of_service':
    case 'invalid':
      return { fg: colors.error, bg: colors.errorContainer };
    // An ageing "full" is no longer certain.
    case 'full_aging':
    case 'static':
    default:
      return { fg: colors.onSurfaceVariant, bg: colors.surfaceContainer2 };
  }
}
