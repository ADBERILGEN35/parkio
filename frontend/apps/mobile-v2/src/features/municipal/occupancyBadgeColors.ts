import type { MunicipalOccupancyPresentationKind } from '@parkio/geo';
import type { ThemeColors, ThemeMode } from '@/theme/tokens';

/**
 * Text and fill of the occupancy badge of a municipal facility. The light theme's amber fill is
 * dark, so its "out of date" text is white: the amber text token on it was close to unreadable.
 */
export function occupancyBadgeColors(
  kind: MunicipalOccupancyPresentationKind,
  colors: ThemeColors,
  mode: ThemeMode,
): { fg: string; bg: string } {
  switch (kind) {
    case 'live':
    case 'aging':
      return { fg: colors.secondary, bg: colors.secondaryContainer };
    case 'stale_live':
      return { fg: mode === 'light' ? colors.onPrimary : colors.tertiary, bg: colors.tertiaryContainer };
    case 'invalid':
      return { fg: colors.error, bg: colors.errorContainer };
    case 'static':
    default:
      return { fg: colors.onSurfaceVariant, bg: colors.surfaceContainer2 };
  }
}
