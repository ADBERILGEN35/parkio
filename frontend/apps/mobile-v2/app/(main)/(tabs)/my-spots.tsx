import { useCallback, useMemo, useRef, useState } from 'react';
import { FlatList, StyleSheet, View, type ViewToken } from 'react-native';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ParkingStatus, Spot } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Chip } from '@/components/ui/Chip';
import { EmptyState } from '@/components/ui/EmptyState';
import { Skeleton } from '@/components/ui/Skeleton';
import { useNowTick } from '@/components/spots/FreshnessRing';
import { SpotCard } from '@/components/spots/SpotCard';
import { spotAt } from '@/components/spots/statusVisuals';
import { RejectionFollowUp } from '@/features/moderation/appeal/RejectionFollowUp';
import { useShareSessionStore } from '@/features/share/shareSessionStore';
import { WithdrawSpotButton, canWithdraw } from '@/features/spots/WithdrawSpotButton';
import { useSpotPhoto } from '@/features/spots/useSpotPhoto';
import { mySpotsQueryOptions } from '@/data/query-options/parking';
import { casesAboutMeQueryOptions } from '@/data/query-options/reports';
import { countLabel } from '@/i18n/countLabel';
import { useT, type Translator } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { confidencePercent } from '@/lib/confidencePercent';
import { isKnownRejectionCode } from '@/lib/getRejectionPresentation';
import { serverTimeAt } from '@/services/serverClock';
import { useTheme } from '@/theme/ThemeProvider';

type Filter = 'all' | 'live' | 'pending' | 'closed';

const FILTER_STATUSES: Record<Exclude<Filter, 'all'>, ParkingStatus[]> = {
  live: ['ACTIVE', 'VERIFIED', 'SUSPICIOUS'],
  pending: ['PENDING_VALIDATION', 'PENDING_REVIEW'],
  closed: ['FILLED', 'EXPIRED', 'REJECTED', 'REVIEW_FAILED'],
};

/** "Park yerlerim" — the owner's spots with status filters (brief §12.6). */
export default function MySpotsScreen() {
  const theme = useTheme();
  const t = useT();
  const router = useRouter();
  const [filter, setFilter] = useState<Filter>('all');
  const { colors } = theme;
  // Tabs stay mounted: a hidden list neither polls, ticks nor loads photos.
  const [focused, setFocused] = useState(true);
  const queryClient = useQueryClient();
  const shownBefore = useRef(false);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      // Nothing polled while hidden: a list that is shown again loads again when it is stale.
      if (shownBefore.current) {
        // A load that is already running is kept, not restarted per tab switch.
        void queryClient.refetchQueries(
          { queryKey: mySpotsQueryOptions().queryKey, stale: true },
          { cancelRefetch: false },
        );
        // A rejection usually comes after the first read of the decisions.
        void queryClient.refetchQueries(
          { queryKey: casesAboutMeQueryOptions().queryKey, type: 'active', stale: true },
          { cancelRefetch: false },
        );
      }
      shownBefore.current = true;
      return () => setFocused(false);
    }, [queryClient]),
  );
  // Each photo link is a request from the shared parking rate limit: only rows on screen ask.
  const [visibleIds, setVisibleIds] = useState<ReadonlySet<string>>(() => new Set());
  // FlatList refuses a handler that changes between renders.
  const onViewableItemsChanged = useCallback(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    setVisibleIds(new Set(viewableItems.filter((item) => item.isViewable).map((item) => String(item.key))));
  }, []);
  // The spinner belongs to a pull, not to the background poll.
  const [pulling, setPulling] = useState(false);

  const mySpots = useQuery({
    ...mySpotsQueryOptions(),
    refetchInterval: focused ? 30_000 : false,
  });
  const refetchMySpots = mySpots.refetch;
  const pullToRefresh = useCallback(() => {
    setPulling(true);
    // The decisions too, where a row reads them: a rejection can come after the listing has ended.
    void Promise.all([
      refetchMySpots(),
      queryClient.refetchQueries({ queryKey: casesAboutMeQueryOptions().queryKey, type: 'active' }),
    ]).finally(() => setPulling(false));
  }, [queryClient, refetchMySpots]);

  const state = queryScreenState(mySpots);
  const spots = useMemo(() => {
    const all = [...(mySpots.data ?? [])].sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
    );
    if (filter === 'all') {
      return all;
    }
    return all.filter((spot) => FILTER_STATUSES[filter].includes(spot.status));
  }, [mySpots.data, filter]);

  const filters: { key: Filter; label: string }[] = [
    { key: 'all', label: t('mySpots.filter.all') },
    { key: 'live', label: t('mySpots.filter.live') },
    { key: 'pending', label: t('mySpots.filter.pending') },
    { key: 'closed', label: t('mySpots.filter.closed') },
  ];

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <AppText variant="headlineLg" style={styles.title}>
        {t('mySpots.title')}
      </AppText>
      <View style={styles.filters}>
        {filters.map((item) => (
          <Chip
            key={item.key}
            label={item.label}
            selected={filter === item.key}
            onPress={() => setFilter(item.key)}
          />
        ))}
      </View>

      {state === 'loading' ? (
        <View style={styles.loading}>
          <Skeleton height={230} radius={16} />
          <Skeleton height={230} radius={16} />
        </View>
      ) : state !== 'ready' ? (
        <QueryFailureState
          state={state}
          error={mySpots.error}
          title={t('mySpots.loadError')}
          onRetry={() => void mySpots.refetch()}
        />
      ) : (
        <FlatList
          data={spots}
          keyExtractor={(spot) => spot.id}
          contentContainerStyle={[styles.list, spots.length === 0 && styles.emptyList]}
          // Inside the list, so an empty list can still be pulled to refresh.
          ListEmptyComponent={
            (mySpots.data?.length ?? 0) > 0 ? (
              // The user has spots, only none in this filter.
              <EmptyState
                title={t('mySpots.emptyFilter.title')}
                ctaLabel={t('mySpots.emptyFilter.cta')}
                onCtaPress={() => setFilter('all')}
              />
            ) : (
              <EmptyState
                title={t('mySpots.empty.title')}
                ctaLabel={t('mySpots.empty.cta')}
                onCtaPress={() => {
                  useShareSessionStore.getState().begin('my-spots', '/(main)/(tabs)/my-spots');
                  router.push({ pathname: '/(main)/share', params: { source: 'camera' } });
                }}
              />
            )
          }
          refreshing={pulling}
          onRefresh={pullToRefresh}
          onViewableItemsChanged={onViewableItemsChanged}
          renderItem={({ item }) => (
            <MySpotRow spot={item} onScreen={focused && visibleIds.has(item.id)} paused={!focused} />
          )}
        />
      )}
    </SafeAreaView>
  );
}

/**
 * Why a spot was refused, in the words of its page; without the decision in the list, the way to that
 * page (a press on the card). Null for any other spot.
 */
function refusalLine(spot: Spot, t: Translator): string | null {
  if (spot.status !== 'REJECTED') return null;
  if (!spot.rejection) return t('mySpots.seeReason');
  // The server's own text for any other code is internal.
  const code = spot.rejection.code?.trim();
  return t((isKnownRejectionCode(code) ? `rejection.codes.${code}` : 'rejection.codes.UNKNOWN') as TranslationKey);
}

function MySpotRow({ spot, onScreen, paused }: { spot: Spot; onScreen: boolean; paused: boolean }) {
  const t = useT();
  const { colors } = useTheme();
  const router = useRouter();
  // A new link is a new signed URL and so a new download of the same picture: a row keeps its
  // link when the app returns to the foreground and gets a fresh one when it mounts again.
  const photo = useSpotPhoto(spot.id, {
    enabled: onScreen,
    refetchOnWindowFocus: false,
    variant: 'small',
  });
  const now = serverTimeAt(useNowTick(10_000, !paused));
  const verifications = countLabel(t, 'spot.verifications', spot.verificationCount);
  const refusal = refusalLine(spot, t);
  const confidence = t('mySpots.confidence', { percent: confidencePercent(spot.confidenceScore) });

  return (
    <View style={styles.row}>
      <SpotCard
        spot={spot}
        photoUri={photo.data ?? null}
        clockPaused={paused}
        onPress={() => router.push({ pathname: '/(main)/spots/[id]', params: { id: spot.id } })}
        footerLabel={[verifications, confidence, refusal].filter(Boolean).join(', ')}
        footer={
          <>
            <View style={styles.ownerFooter}>
              <Chip
                icon="check-circle-outline"
                label={verifications}
                size="sm"
              />
              <Chip
                icon="chart-arc"
                label={confidence}
                size="sm"
              />
            </View>
            {refusal ? (
              <AppText variant="bodySm" color={spot.rejection ? colors.onSurfaceVariant : colors.primaryInk}>
                {refusal}
              </AppText>
            ) : null}
          </>
        }
      />
      {/* Outside the card: the card is one button, and a screen reader could not reach a link in it. */}
      <RejectionFollowUp spot={spot} />
      {canWithdraw(spotAt(spot, now)) ? <WithdrawSpotButton spot={spot} inList /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  title: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 8 },
  filters: { flexDirection: 'row', gap: 8, paddingHorizontal: 20, paddingBottom: 10 },
  loading: { padding: 20, gap: 14 },
  list: { padding: 20, paddingTop: 6, gap: 14, paddingBottom: 28 },
  emptyList: { flexGrow: 1, justifyContent: 'center' },
  row: { gap: 6 },
  ownerFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, marginTop: 2 },
});
