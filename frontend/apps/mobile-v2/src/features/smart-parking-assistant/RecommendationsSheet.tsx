import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';
import BottomSheet, { BottomSheetFlatList } from '@gorhom/bottom-sheet';
import type { Destination, ParkingCandidate, RecommendationResponse } from '@parkio/types';
import type { UseQueryResult } from '@tanstack/react-query';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { useCloseOnBack } from '@/features/map/useCloseOnBack';
import { useT } from '@/i18n/LocaleProvider';
import { radius as radiusTokens, shadows } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';
import { RecommendationCard } from './RecommendationCard';

export type RecommendationsSheetProps = {
  destination: Destination;
  recommendations: UseQueryResult<RecommendationResponse, Error>;
  selectedCandidateId: string | null;
  onSelectCandidate: (candidate: ParkingCandidate) => void;
  onChangeDestination: () => void;
  onClearDestination: () => void;
  /** Hide sheet peek while SpotSheet / MunicipalFacilitySheet is open. */
  suppressed?: boolean;
  parkHereEnabled?: boolean;
  /**
   * Android Back: an expanded sheet drops to its peek, a peeking one closes the recommendations
   * (as "clear destination" does). Off while another screen is on top of the map.
   */
  closeOnBack?: boolean;
};

const PEEK = 220;

export function RecommendationsSheet({
  destination,
  recommendations,
  selectedCandidateId,
  onSelectCandidate,
  onChangeDestination,
  onClearDestination,
  suppressed = false,
  parkHereEnabled = false,
  closeOnBack = true,
}: RecommendationsSheetProps) {
  const t = useT();
  const theme = useTheme();
  const { colors } = theme;
  const sheetRef = useRef<BottomSheet>(null);
  const snapPoints = useMemo(() => [PEEK, '58%'], []);

  // Screen clock (#669): the cards age cached live occupancy from the time the answer arrived.
  const nowMs = useNowTick(30_000);
  const clock = useMemo(
    () => ({ nowMs, receivedAtMs: recommendations.dataUpdatedAt }),
    [nowMs, recommendations.dataUpdatedAt],
  );

  const candidates = recommendations.data?.candidates ?? [];
  const loading = recommendations.isFetching && !recommendations.data;
  // A failed background refetch keeps the list it had (PKREC-21): only a sheet with no answer at
  // all shows the error. The header count then matches what is listed.
  const error = recommendations.isError && !recommendations.data;
  const refreshFailed = recommendations.isError && Boolean(recommendations.data);
  const empty = Boolean(recommendations.data) && !loading && candidates.length === 0;
  const [expanded, setExpanded] = useState(false);

  useCloseOnBack(closeOnBack && !suppressed, () => {
    if (expanded) {
      sheetRef.current?.snapToIndex(0);
      setExpanded(false);
      return;
    }
    onClearDestination();
  });
  const partial = Boolean(recommendations.data?.partial);

  useEffect(() => {
    if (suppressed) {
      sheetRef.current?.close();
      return;
    }
    sheetRef.current?.snapToIndex(0);
  }, [destination.label, suppressed]);

  const handleChange = useCallback((index: number) => {
    // Keep destination even if user pans sheet down — clear is explicit.
    setExpanded(index > 0);
  }, []);

  if (suppressed) {
    return null;
  }

  return (
    <BottomSheet
      ref={sheetRef}
      snapPoints={snapPoints}
      index={0}
      enablePanDownToClose={false}
      onChange={handleChange}
      backgroundStyle={[
        { backgroundColor: colors.surface, borderRadius: radiusTokens.sheet },
        shadows.ambientDeep,
      ]}
      handleIndicatorStyle={{ backgroundColor: colors.outlineVariant, width: 36 }}
    >
      <View style={styles.header}>
        <AppText
          variant="titleMd"
          numberOfLines={2}
          accessibilityRole="header"
          testID="assistant-recommendations-heading"
        >
          {t('assistant.recommendationsHeader', { destination: destination.label })}
        </AppText>
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {loading
            ? t('common.loading')
            : t('assistant.resultCount', { count: candidates.length })}
        </AppText>
        <View style={styles.actions}>
          <Pressable
            onPress={onChangeDestination}
            accessibilityRole="button"
            accessibilityLabel={t('assistant.changeDestination')}
            style={styles.linkBtn}
          >
            <AppText variant="labelMd" color={colors.primaryInk}>
              {t('assistant.changeDestination')}
            </AppText>
          </Pressable>
          <Pressable
            onPress={onClearDestination}
            accessibilityRole="button"
            accessibilityLabel={t('assistant.clearDestination')}
            style={styles.linkBtn}
          >
            <AppText variant="labelMd" color={colors.onSurfaceVariant}>
              {t('assistant.clearDestination')}
            </AppText>
          </Pressable>
        </View>
        {partial ? (
          <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.banner}>
            {t('assistant.partialInventory')}
          </AppText>
        ) : null}
        {refreshFailed ? (
          <View style={styles.refreshFailed} testID="assistant-recommendations-refresh-failed">
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.refreshText}>
              {t('assistant.refreshFailed')}
            </AppText>
            <Pressable
              onPress={() => void recommendations.refetch()}
              accessibilityRole="button"
              accessibilityLabel={t('common.retry')}
              style={styles.linkBtn}
            >
              <AppText variant="labelMd" color={colors.primaryInk}>
                {t('common.retry')}
              </AppText>
            </Pressable>
          </View>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.centerBlock}>
          <ActivityIndicator color={colors.primary} accessibilityLabel={t('common.loading')} />
        </View>
      ) : null}

      {error ? (
        <View style={styles.centerBlock}>
          <AppText variant="bodyMd" color={colors.onSurface}>
            {t('assistant.recommendError')}
          </AppText>
          <Button label={t('common.retry')} onPress={() => void recommendations.refetch()} />
        </View>
      ) : null}

      {empty ? (
        <View style={styles.centerBlock}>
          <AppText variant="bodyMd">{t('assistant.emptyTitle')}</AppText>
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {t('assistant.emptyDescription')}
          </AppText>
        </View>
      ) : null}

      {!error && candidates.length > 0 ? (
        <BottomSheetFlatList
          data={candidates}
          keyExtractor={(item) => item.id}
          contentContainerStyle={styles.list}
          renderItem={({ item, index }) => (
            <RecommendationCard
              candidate={item}
              rankIndex={index}
              recommended={index === 0 && recommendations.data?.rankingStatus === 'APPLIED'}
              selected={item.id === selectedCandidateId}
              onSelect={onSelectCandidate}
              parkHereEnabled={parkHereEnabled}
              clock={clock}
            />
          )}
        />
      ) : null}
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 16, paddingBottom: 8, gap: 4 },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 16, marginTop: 4 },
  linkBtn: { minHeight: 44, justifyContent: 'center' },
  banner: { marginTop: 4 },
  refreshFailed: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  refreshText: { flex: 1 },
  list: { paddingHorizontal: 16, paddingBottom: 28, gap: 10 },
  centerBlock: { paddingHorizontal: 16, paddingVertical: 20, gap: 12 },
});
