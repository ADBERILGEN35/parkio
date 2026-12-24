import { StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Glass } from '@/components/ui/Glass';
import { PressableScale } from '@/components/ui/PressableScale';
import { countLabel } from '@/i18n/countLabel';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';
import {
  discoveryFailureCopyKey,
  type DiscoveryLoadState,
} from '@/features/map/discoveryQueryState';
import type { MunicipalFilterEmptyReason, MunicipalFilterSummaryCounts } from './municipalFilterPipeline';

export interface MunicipalSummaryBannerProps {
  visible: boolean;
  summary: MunicipalFilterSummaryCounts;
  emptyReason: MunicipalFilterEmptyReason | null;
  resultLimitReached: boolean;
  resultLimit: number;
  /**
   * The nearby query's state (#683). Until it has data, loading, errors, rate limits and
   * offline get their own line; only a successful empty answer reads "none nearby".
   */
  state?: DiscoveryLoadState;
  onRetry?: () => void;
  onResetFilters?: () => void;
  showReset?: boolean;
}

/**
 * Compact municipal result summary for the map overlay.
 * Scope: current nearby query after client filters (bounded by radius + limit).
 */
export function MunicipalSummaryBanner({
  visible,
  summary,
  emptyReason,
  resultLimitReached,
  resultLimit,
  state = 'ready',
  onRetry,
  onResetFilters,
  showReset,
}: MunicipalSummaryBannerProps) {
  const t = useT();
  const theme = useTheme();
  const { colors } = theme;

  if (!visible) return null;

  if (state === 'loading') {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
          {t('map.municipal.summary.loading')}
        </AppText>
      </Glass>
    );
  }

  if (state !== 'ready') {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText variant="bodySm" color={colors.onSurface} accessibilityLiveRegion="polite">
          {t(discoveryFailureCopyKey(state, 'map.municipal.summary.error'))}
        </AppText>
        {onRetry ? (
          <PressableScale
            onPress={onRetry}
            accessibilityRole="button"
            accessibilityLabel={t('map.municipal.summary.retryA11y')}
          >
            <AppText variant="labelSm" color={colors.primaryInk}>
              {t('map.state.retry')}
            </AppText>
          </PressableScale>
        ) : null}
      </Glass>
    );
  }

  if (emptyReason === 'filtered') {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText
          variant="bodySm"
          color={colors.onSurface}
          accessibilityLiveRegion="polite"
          accessibilityLabel={t('map.municipal.summary.filteredEmptyA11y')}
        >
          {t('map.municipal.summary.filteredEmpty')}
        </AppText>
        {showReset && onResetFilters ? (
          <PressableScale
            onPress={onResetFilters}
            accessibilityRole="button"
            accessibilityLabel={t('map.municipal.filters.reset')}
          >
            <AppText variant="labelSm" color={colors.primaryInk}>
              {t('map.municipal.filters.reset')}
            </AppText>
          </PressableScale>
        ) : null}
      </Glass>
    );
  }

  if (emptyReason === 'none_nearby' || summary.total === 0) {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
          {t('map.municipal.summary.noneNearby')}
        </AppText>
      </Glass>
    );
  }

  const totalLabel = resultLimitReached
    ? t('map.municipal.summary.totalCapped', { count: resultLimit })
    : countLabel(t, 'map.municipal.summary.total', summary.total);

  const lines: string[] = [totalLabel];
  if (summary.live > 0) {
    lines.push(t('map.municipal.summary.live', { count: summary.live }));
  }
  if (summary.staticOnly > 0) {
    lines.push(t('map.municipal.summary.static', { count: summary.staticOnly }));
  }
  if (summary.staleLive > 0) {
    lines.push(t('map.municipal.summary.staleLive', { count: summary.staleLive }));
  }
  if (summary.closed > 0) {
    lines.push(t('map.municipal.summary.closed', { count: summary.closed }));
  }

  const a11y = lines.join('. ');

  return (
    <Glass radius={16} style={styles.host} contentStyle={styles.content}>
      <View
        accessible
        accessibilityRole="summary"
        accessibilityLabel={a11y}
        accessibilityLiveRegion="polite"
        style={styles.lines}
      >
        {lines.map((line) => (
          <AppText key={line} variant="bodySm" color={colors.onSurface} numberOfLines={2}>
            {line}
          </AppText>
        ))}
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  host: { alignSelf: 'stretch' },
  content: { paddingHorizontal: 12, paddingVertical: 10, gap: 6 },
  lines: { gap: 2 },
});
