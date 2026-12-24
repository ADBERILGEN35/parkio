import { Pressable, StyleSheet, View } from 'react-native';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { discoveryFailureCopyKey, type DiscoveryFailureKind } from '@/features/map/discoveryQueryState';
import { countLabel } from '@/i18n/countLabel';
import { useT } from '@/i18n/LocaleProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** Discovery origin semantics for truthful summary copy. */
export type PublicExploreSummaryOrigin = 'user-location' | 'area';

export interface PublicExploreSummaryProps {
  visible: boolean;
  loading: boolean;
  /** Why the last read failed; null while it did not. */
  error: DiscoveryFailureKind | null;
  /** Renderable marker count — never municipalTotalInScope. */
  visibleCount: number;
  /**
   * `user-location` only when real GPS succeeded and no destination is selected.
   * Destination and default/fallback origins use `area`.
   */
  origin: PublicExploreSummaryOrigin;
  /**
   * Server-owned communitySpotCountInScope.
   * null = privacy threshold / absent → show nothing (never invent "0").
   */
  communitySpotCountInScope?: number | null;
  /** Server-owned municipalHiddenCount — compact +M when > 0 (auth-gated). */
  municipalHiddenCount?: number;
  onMunicipalHiddenPress?: () => void;
  onCommunityPress?: () => void;
  onRetry?: () => void;
  /** Set far from the cities whose car parks the app knows: they are named, with the way to one. */
  onShowCity?: () => void;
}

/** Compact public municipal summary (Glass overlay, mobile-v2 pattern). */
export function PublicExploreSummary({
  visible,
  loading,
  error,
  visibleCount,
  origin,
  communitySpotCountInScope = null,
  municipalHiddenCount = 0,
  onMunicipalHiddenPress,
  onCommunityPress,
  onRetry,
  onShowCity,
}: PublicExploreSummaryProps) {
  const t = useT();
  const theme = useTheme();
  const { colors } = theme;

  if (!visible) return null;

  if (loading && visibleCount === 0 && !error) {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
          {t('publicExplore.summary.loading')}
        </AppText>
      </Glass>
    );
  }

  if (error) {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText variant="bodySm" color={colors.onSurface} accessibilityLiveRegion="polite">
          {t(discoveryFailureCopyKey(error, 'publicExplore.summary.error'))}
        </AppText>
        {onRetry ? (
          <Button label={t('common.retry')} variant="ghost" size="md" onPress={onRetry} />
        ) : null}
      </Glass>
    );
  }

  if (visibleCount === 0) {
    return (
      <Glass radius={16} style={styles.host} contentStyle={styles.content}>
        <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
          {t('publicExplore.summary.empty')}
        </AppText>
        {onShowCity ? (
          <>
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {t('map.empty.cities')}
            </AppText>
            <Button label={t('map.empty.showCity')} variant="tonal" size="sm" onPress={onShowCity} />
          </>
        ) : null}
      </Glass>
    );
  }

  const primaryKey =
    origin === 'user-location'
      ? 'publicExplore.summary.nearYou'
      : 'publicExplore.summary.inArea';
  const primaryLabel = countLabel(t, primaryKey, visibleCount);

  const showCommunity = communitySpotCountInScope != null;
  const communityLabel = showCommunity
    ? countLabel(t, 'publicExplore.summary.communitySupport', communitySpotCountInScope)
    : null;

  const showHidden = municipalHiddenCount > 0;
  const hiddenLabel = showHidden
    ? countLabel(t, 'publicExplore.teaser.municipalHidden', municipalHiddenCount)
    : null;

  const a11yParts = [primaryLabel];
  if (communityLabel) a11yParts.push(communityLabel);
  if (hiddenLabel) a11yParts.push(hiddenLabel);

  return (
    <Glass radius={16} style={styles.host} contentStyle={styles.content}>
      <View accessibilityLiveRegion="polite" accessibilityRole="summary" accessibilityLabel={a11yParts.join('. ')}>
        <AppText variant="bodySm" color={colors.onSurface}>
          {primaryLabel}
        </AppText>

        {showCommunity && communityLabel ? (
          onCommunityPress ? (
            <Pressable
              onPress={onCommunityPress}
              accessibilityRole="button"
              accessibilityLabel={communityLabel}
              hitSlop={6}
              style={styles.secondaryPress}
            >
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {communityLabel}
              </AppText>
            </Pressable>
          ) : (
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.secondary}>
              {communityLabel}
            </AppText>
          )
        ) : null}

        {showHidden && hiddenLabel ? (
          onMunicipalHiddenPress ? (
            <Pressable
              onPress={onMunicipalHiddenPress}
              accessibilityRole="button"
              accessibilityLabel={hiddenLabel}
              hitSlop={8}
              style={styles.secondaryPress}
            >
              <AppText variant="bodySm" color={colors.primaryInk}>
                {hiddenLabel}
              </AppText>
            </Pressable>
          ) : (
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.secondary}>
              {hiddenLabel}
            </AppText>
          )
        ) : null}
      </View>
    </Glass>
  );
}

const styles = StyleSheet.create({
  host: { alignSelf: 'stretch' },
  content: { paddingHorizontal: 12, paddingVertical: 10, gap: 4 },
  secondary: { marginTop: 2 },
  secondaryPress: { marginTop: 2, alignSelf: 'flex-start' },
});
