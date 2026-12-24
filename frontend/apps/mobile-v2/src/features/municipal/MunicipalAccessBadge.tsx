import type { MaterialCommunityIcons } from '@expo/vector-icons';
import type { MunicipalAccessClassification } from '@parkio/types';
import { Badge } from '@/components/ui/Badge';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { municipalAccessIntent } from './presentMunicipalFacility';

/**
 * Access restriction badge (#683): shown in the sheet and on the detail screen, as web does,
 * before the user commits to a facility. Unknown access never reads as public.
 */
export function MunicipalAccessBadge({ access }: { access: MunicipalAccessClassification | null }) {
  const t = useT();
  const { colors, mode } = useTheme();
  if (!access) return null;
  const intent = municipalAccessIntent(access);
  const visual: { icon: keyof typeof MaterialCommunityIcons.glyphMap; fg: string; bg: string } =
    intent === 'open'
      ? { icon: 'lock-open-variant-outline', fg: colors.secondary, bg: colors.secondaryContainer }
      : intent === 'restricted'
        ? {
            icon: 'lock-outline',
            // The light theme's amber fill is dark: white on it, as in occupancyBadgeColors.
            fg: mode === 'light' ? colors.onPrimary : colors.tertiary,
            bg: colors.tertiaryContainer,
          }
        : { icon: 'help-circle-outline', fg: colors.onSurfaceVariant, bg: colors.surfaceContainer2 };
  return (
    <Badge
      label={t(`map.municipal.access.${access}`)}
      icon={visual.icon}
      fg={visual.fg}
      bg={visual.bg}
      size="sm"
    />
  );
}
