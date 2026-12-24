import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { PointTransactionEntry } from '@parkio/types';
import {
  QueryFailureState,
  queryScreenState,
  useQueryScreen,
} from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { LevelProgressBar } from '@/components/ui/LevelProgressBar';
import { RadiusDiagram } from '@/components/ui/RadiusDiagram';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { useNowTick } from '@/components/spots/FreshnessRing';
import {
  accessPolicyQueryOptions,
  levelsQueryOptions,
  myLevelQueryOptions,
  myPointsQueryOptions,
} from '@/data/query-options/gamification';
import { ledgerAmount, ledgerRefund } from '@/features/profile/ledgerAmount';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatRadius, formatRelative } from '@/lib/time';
import { useTheme } from '@/theme/ThemeProvider';

/** "Katkılarım" (pen `tJsqx`): level hero, radius diagram, benefits, ledger, roadmap. */
export default function ImpactScreen() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const insets = useSafeAreaInsets();
  const now = useNowTick(60_000);
  const { colors } = theme;

  const level = useQuery(myLevelQueryOptions());
  const points = useQuery(myPointsQueryOptions());
  const policy = useQuery(accessPolicyQueryOptions());
  const levels = useQuery(levelsQueryOptions());

  // Without either answer there is no level to name: "level 1" would read as lost points (MB-11).
  const currentLevel = level.data?.currentLevel ?? policy.data?.currentLevel;
  const nextRule =
    currentLevel === undefined
      ? null
      : (levels.data?.find((rule) => rule.level === currentLevel + 1) ?? null);
  const progressFraction = (() => {
    const standing = level.data;
    if (!standing) {
      return null;
    }
    if (standing.nextLevelMinPoints === null) {
      return 1;
    }
    const span = standing.nextLevelMinPoints - standing.currentLevelMinPoints;
    return span > 0 ? (standing.totalPoints - standing.currentLevelMinPoints) / span : 1;
  })();

  const loadMissing = () =>
    Promise.all(
      [level, points, policy, levels]
        .filter((read) => read.data === undefined)
        .map((read) => read.refetch()),
    );
  const levelState = queryScreenState(level);
  const { state: standingState, failure: standingFailure } = useQueryScreen({
    state:
      levelState === 'loading' || queryScreenState(policy) === 'loading'
        ? 'loading'
        : currentLevel !== undefined
          ? 'ready'
          : levelState === 'offline'
            ? 'offline'
            : 'error',
    error: level.error ?? policy.error,
    refetch: loadMissing,
  });
  const { state: pointsState, failure: pointsFailure } = useQueryScreen(
    { state: queryScreenState(points), error: points.error, refetch: loadMissing },
    standingState === 'ready' ? '' : null,
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('impact.title')} />
      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
        showsVerticalScrollIndicator={false}
      >
        {standingState === 'loading' ? (
          <View style={styles.loading}>
            <Skeleton height={64} />
            <Skeleton height={200} radius={16} />
            <Skeleton height={90} radius={16} />
          </View>
        ) : standingState !== 'ready' || currentLevel === undefined ? (
          <QueryFailureState {...standingFailure} title={t('impact.error')} />
        ) : (
          <>
            {/* Level hero */}
            <View style={styles.hero}>
              <View style={styles.heroRow}>
                <AppText variant="headlineMd" accessibilityRole="text">
                  {t('common.level')} {currentLevel}
                </AppText>
                {level.data ? (
                  <AppText variant="bodySm" tabular color={colors.onSurfaceVariant}>
                    {level.data.nextLevelMinPoints !== null
                      ? t('impact.progressLabel', {
                          points: level.data.totalPoints,
                          nextMin: level.data.nextLevelMinPoints,
                        })
                      : t('impact.maxLevel')}
                  </AppText>
                ) : null}
              </View>
              {progressFraction !== null ? <LevelProgressBar fraction={progressFraction} /> : null}
            </View>

            {/* The reach of a level (brief §5.7); not applied yet, see the note below. */}
            {policy.data && (
              <View style={styles.section}>
                <RadiusDiagram
                  currentLabel={formatRadius(policy.data.searchRadiusMeters, locale)}
                  nextLabel={
                    nextRule
                      ? `${t('common.level')} ${nextRule.level} · ${formatRadius(nextRule.searchRadiusMeters, locale)}`
                      : null
                  }
                />
              </View>
            )}

            {/* Current benefits */}
            {policy.data && (
              <View style={styles.statsRow}>
                <StatTile
                  icon="radar"
                  value={formatRadius(policy.data.searchRadiusMeters, locale)}
                  label={t('impact.stat.radius')}
                />
                <StatTile
                  icon="format-list-numbered"
                  value={String(policy.data.resultLimit)}
                  label={t('impact.stat.results')}
                />
                <StatTile
                  icon="eye-outline"
                  value={String(policy.data.dailyViewLimit)}
                  label={t('impact.stat.dailyViews')}
                />
              </View>
            )}
            {(policy.data?.verifiedSpotPriority || policy.data?.notificationPriority) && (
              <View style={styles.perks}>
                {policy.data.verifiedSpotPriority && (
                  <Chip icon="check-decagram-outline" label={t('impact.perk.verifiedPriority')} size="sm" />
                )}
                {policy.data.notificationPriority && (
                  <Chip icon="bell-ring-outline" label={t('impact.perk.notificationPriority')} size="sm" />
                )}
              </View>
            )}

            {policy.data && <LevelLimitsNote />}

            {/* Recent point ledger */}
            <Card style={styles.ledger}>
              <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                {t('impact.recent.title')}
              </AppText>
              {pointsState === 'loading' ? (
                <Skeleton height={56} radius={10} />
              ) : pointsState !== 'ready' ? (
                <QueryFailureState {...pointsFailure} title={t('impact.recent.error')} />
              ) : points.data && points.data.recentTransactions.length > 0 ? (
                points.data.recentTransactions.slice(0, 12).map((entry, index) => (
                  <LedgerRow key={`${entry.createdAt}-${index}`} entry={entry} locale={locale} now={now} />
                ))
              ) : (
                <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                  {t('impact.recent.empty')}
                </AppText>
              )}
            </Card>

            {/* Level roadmap */}
            {levels.data && (
              <View style={styles.roadmap}>
                <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
                  {t('impact.roadmap.title')}
                </AppText>
                <LevelLimitsNote />
                {levels.data
                  .slice()
                  .sort((a, b) => a.level - b.level)
                  .map((rule) => {
                    const isCurrent = rule.level === currentLevel;
                    return (
                      <Card
                        key={rule.level}
                        tone={isCurrent ? 3 : 1}
                        padding={14}
                        shadow={false}
                        style={styles.roadmapCard}
                      >
                        <View
                          style={[
                            styles.levelBubble,
                            {
                              backgroundColor: isCurrent ? colors.primary : colors.surface,
                            },
                          ]}
                        >
                          <AppText
                            variant="titleMd"
                            tabular
                            color={isCurrent ? colors.onPrimary : colors.onSurfaceVariant}
                          >
                            {rule.level}
                          </AppText>
                        </View>
                        <View style={styles.roadmapLabels}>
                          <AppText variant="bodyMd">
                            {t('impact.roadmap.perLevel', {
                              radius: formatRadius(rule.searchRadiusMeters, locale),
                              results: rule.resultLimit,
                              views: rule.dailyViewLimit,
                            })}
                          </AppText>
                          <AppText variant="labelSm" tabular color={colors.onSurfaceVariant}>
                            ≥ {rule.minPoints} {t('common.points')}
                          </AppText>
                        </View>
                        {(rule.verifiedSpotPriority || rule.notificationPriority) && (
                          <MaterialCommunityIcons name="star-outline" size={16} color={colors.tertiary} />
                        )}
                      </Card>
                    );
                  })}
              </View>
            )}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

/** No service applies the limits and priorities of a level today (#811), so they never read as if. */
function LevelLimitsNote() {
  const theme = useTheme();
  const t = useT();
  return (
    <AppText variant="bodySm" color={theme.colors.onSurfaceVariant}>
      {t('impact.limitsNotApplied')}
    </AppText>
  );
}

function StatTile({
  icon,
  value,
  label,
}: {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  value: string;
  label: string;
}) {
  const theme = useTheme();
  return (
    <Card tone={1} padding={12} shadow={false} style={styles.statTile}>
      {/* One stop: "20 sonuç", not "20" then "sonuç" (MPROF-10). */}
      <View accessible accessibilityLabel={`${value} ${label}`} style={styles.statTileContent}>
        <MaterialCommunityIcons name={icon} size={17} color={theme.colors.primaryInk} />
        <AppText variant="titleMd" tabular>
          {value}
        </AppText>
        <AppText variant="labelSm" color={theme.colors.onSurfaceVariant}>
          {label}
        </AppText>
      </View>
    </Card>
  );
}

function LedgerRow({
  entry,
  locale,
  now,
}: {
  entry: PointTransactionEntry;
  locale: 'tr' | 'en';
  now: number;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const amount = ledgerAmount(entry);
  // GAM-03: a refund keeps the source of what it undoes; say that it gives or takes it back.
  const refund = ledgerRefund(entry);
  const when = formatRelative(entry.createdAt, now, locale);
  const source = t(`impact.source.${entry.sourceType}`);
  const detail = refund ? `${t(`impact.refund.${refund}`)} · ${when}` : when;
  // MPROF-10: one stop per row, with the points in words ("25 puan kazanıldı"), not "+25".
  const points = Math.abs(entry.points);
  const spokenAmount =
    amount.tone === 'earned'
      ? t('impact.ledger.earned', { points })
      : amount.tone === 'lost'
        ? t('impact.ledger.lost', { points })
        : `0 ${t('common.points')}`;
  return (
    <View style={styles.ledgerRow} accessible accessibilityLabel={`${source}, ${detail}, ${spokenAmount}`}>
      <View style={styles.ledgerLabels}>
        <AppText variant="bodyMd" numberOfLines={1}>
          {source}
        </AppText>
        <AppText variant="labelSm" color={colors.onSurfaceVariant}>
          {detail}
        </AppText>
      </View>
      <AppText
        variant="titleMd"
        tabular
        color={
          amount.tone === 'earned'
            ? colors.secondary
            : amount.tone === 'lost'
              ? colors.error
              : colors.onSurfaceVariant
        }
      >
        {amount.text}
      </AppText>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 20, paddingTop: 6, gap: 16 },
  loading: { gap: 14 },
  hero: { gap: 8 },
  heroRow: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between' },
  section: { gap: 8 },
  statsRow: { flexDirection: 'row', gap: 8 },
  statTile: { flex: 1, alignItems: 'center', gap: 3 },
  statTileContent: { alignSelf: 'stretch', alignItems: 'center', gap: 3 },
  perks: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  ledger: { gap: 10 },
  ledgerRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  ledgerLabels: { flex: 1, gap: 1 },
  roadmap: { gap: 8 },
  roadmapCard: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  levelBubble: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roadmapLabels: { flex: 1, gap: 1 },
});
