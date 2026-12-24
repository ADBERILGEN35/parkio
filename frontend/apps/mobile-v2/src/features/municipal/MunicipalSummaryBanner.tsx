import { StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { SpokenText } from '@/components/ui/Spoken';
import { useNews } from '@/components/ui/announce';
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

  const filteredEmpty = emptyReason === 'filtered';
  const noneNearby = emptyReason === 'none_nearby' || summary.total === 0;
  const line =
    state === 'loading'
      ? t('map.municipal.summary.loading')
      : state !== 'ready'
        ? t(discoveryFailureCopyKey(state, 'map.municipal.summary.error'))
        : filteredEmpty
          ? t('map.municipal.summary.filteredEmpty')
          : noneNearby
            ? t('map.municipal.summary.noneNearby')
            : resultLimitReached
              ? t('map.municipal.summary.totalCapped', { count: resultLimit })
              : countLabel(t, 'map.municipal.summary.total', summary.total);
  const news = useNews(line, !visible);

  if (!visible) return null;

  if (state === 'loading') {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <SpokenText variant="bodySm" color={colors.onSurfaceVariant} spoken={news}>
          {line}
        </SpokenText>
      </Glass>
    );
  }

  if (state !== 'ready') {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <SpokenText variant="bodySm" color={colors.onSurface} spoken={news}>
          {line}
        </SpokenText>
        {onRetry ? (
          <Button
            label={t('map.state.retry')}
            size="sm"
            variant="tonal"
            accessibilityLabel={t('map.municipal.summary.retryA11y')}
            onPress={onRetry}
          />
        ) : null}
      </Glass>
    );
  }

  if (filteredEmpty) {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <SpokenText
          variant="bodySm"
          color={colors.onSurface}
          accessibilityLabel={t('map.municipal.summary.filteredEmptyA11y')}
          spoken={news}
        >
          {line}
        </SpokenText>
        {showReset && onResetFilters ? (
          <Button
            label={t('map.municipal.filters.reset')}
            size="sm"
            variant="tonal"
            onPress={onResetFilters}
          />
        ) : null}
      </Glass>
    );
  }

  if (noneNearby) {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <SpokenText variant="bodySm" color={colors.onSurfaceVariant} spoken={news}>
          {line}
        </SpokenText>
      </Glass>
    );
  }

  // These numbers move by themselves as readings come in and grow old: read with the box, never said.
  const details: string[] = [];
  if (summary.live > 0) {
    details.push(t('map.municipal.summary.live', { count: summary.live }));
  }
  if (summary.staticOnly > 0) {
    details.push(t('map.municipal.summary.static', { count: summary.staticOnly }));
  }
  if (summary.staleLive > 0) {
    details.push(t('map.municipal.summary.staleLive', { count: summary.staleLive }));
  }
  if (summary.closed > 0) {
    details.push(t('map.municipal.summary.closed', { count: summary.closed }));
  }

  return (
    <Glass radius={16} style={styles.host} contentStyle={styles.content}>
      <View
        accessible
        accessibilityRole="summary"
        accessibilityLabel={[line, ...details].join('. ')}
        style={styles.lines}
      >
        <SpokenText variant="bodySm" color={colors.onSurface} numberOfLines={2} spoken={news}>
          {line}
        </SpokenText>
        {details.map((detail) => (
          <AppText key={detail} variant="bodySm" color={colors.onSurface} numberOfLines={2}>
            {detail}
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
