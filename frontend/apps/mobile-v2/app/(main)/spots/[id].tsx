import { useContext, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { DETAIL_ZOOM } from '@parkio/geo';
import { isWithdrawnByOwner, type PublicSpot } from '@parkio/types';
import { onePagePer } from '@/components/navigation/onePagePer';
import { AppText } from '@/components/ui/AppText';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { PageInFront, useTitleFocus } from '@/components/ui/announce';
import { EmptyState } from '@/components/ui/EmptyState';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Glass } from '@/components/ui/Glass';
import { IconButton } from '@/components/ui/IconButton';
import { Skeleton } from '@/components/ui/Skeleton';
import { SpokenText } from '@/components/ui/Spoken';
import { CountdownText } from '@/components/spots/CountdownText';
import { FreshnessRing, useNowTick } from '@/components/spots/FreshnessRing';
import { isOpenSpot, spotAt, spotCommunityWarning, statusVisual } from '@/components/spots/statusVisuals';
import { spotChips, spotTitle } from '@/components/spots/spotChips';
import { spotStatusLabel } from '@/components/spots/spotStatusLabel';
import { RejectionFollowUp } from '@/features/moderation/appeal/RejectionFollowUp';
import { DecisionCard } from '@/features/moderation/decision';
import { discoveryFailureCopyKey, discoveryFailureKind } from '@/features/map/discoveryQueryState';
import { MapSurface } from '@/features/map/MapSurface';
import { useGone } from '@/features/map/useGone';
import { useSteadyLoad } from '@/features/map/useSteadyLoad';
import { ActiveParkingSessionBanner } from '@/features/parking/ActiveParkingSessionBanner';
import { SpotActions } from '@/features/spots/SpotActions';
import { SpotDirectionsButton, canDriveTo } from '@/features/spots/SpotDirectionsButton';
import { WithdrawSpotButton, canWithdraw } from '@/features/spots/WithdrawSpotButton';
import {
  EndedSpotReport,
  SpotReportSheets,
  useSpotReport,
  type SpotReport,
} from '@/features/spots/SpotReport';
import { useOwnerWait } from '@/features/spots/useOwnerWait';
import { useOwnSpot } from '@/features/spots/useOwnSpot';
import { useSavedVehicleType } from '@/features/spots/useSavedVehicleType';
import { useSpotPhoto } from '@/features/spots/useSpotPhoto';
import { SpotPhoto } from '@/components/spots/SpotPhoto';
import { parkingKeys } from '@/data/keys';
import {
  activeParkingSessionQueryOptions,
  spotDetailQueryOptions,
} from '@/data/query-options/parking';
import { useLoadedNews } from '@/hooks/useLoadedNews';
import { countLabel } from '@/i18n/countLabel';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import {
  getRejectionPresentation,
  isLegacySystemMigrationRejection,
} from '@/lib/getRejectionPresentation';
import { confidencePercent } from '@/lib/confidencePercent';
import { formatCountdown, formatMoment, remainingFraction, remainingMs } from '@/lib/time';
import { serverTimeAt } from '@/services/serverClock';
import { radius as radiusTokens } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

export default onePagePer('id', SpotDetailScreen);

/** The report is held here: its form stays when the spot ends while a note is being written. */
function SpotDetailScreen() {
  const t = useT();
  const params = useLocalSearchParams<{ id: string }>();
  const spotId = typeof params.id === 'string' ? params.id : '';
  const queryClient = useQueryClient();
  // The answer, by its time, that the page had when a press was refused with the sentence of a gone spot.
  const [goneSaidOf, setGoneSaidOf] = useState<number>();
  const onRefused = (sentence: string) => {
    if (sentence !== t('spot.notFound')) return;
    setGoneSaidOf(queryClient.getQueryState(parkingKeys.spot(spotId))?.dataUpdatedAt);
  };
  const report = useSpotReport(spotId, onRefused);
  const inFront = useContext(PageInFront);
  return (
    <>
      {/* What happens to the spot while the sheet of the report covers it is said when the sheet goes. */}
      <PageInFront.Provider value={inFront && !report.open}>
        <SpotDetail spotId={spotId} report={report} onRefused={onRefused} goneSaidOf={goneSaidOf} />
      </PageInFront.Provider>
      <SpotReportSheets report={report} />
    </>
  );
}

/** Full-screen spot detail (pen `Z7mqs4`, brief §12.4) with status variants. */
function SpotDetail({
  spotId,
  report,
  onRefused,
  goneSaidOf,
}: {
  spotId: string;
  report: SpotReport;
  onRefused: (sentence: string) => void;
  goneSaidOf: number | undefined;
}) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const router = useRouter();
  // A spot link that opened the app has no screen to go back to; Back then opens the map (#723).
  const backToMap = () => (router.canGoBack() ? router.back() : router.replace('/(main)/(tabs)/map'));
  const insets = useSafeAreaInsets();
  const now = serverTimeAt(useNowTick(1000));
  const { colors } = theme;
  // An older server hides a claimed spot from its claimer (the next GET is a 404), so the
  // screen remembers a claim whose answer named no parking record instead of reading that 404 as
  // "taken by someone else". A newer server answers the claimer with the spot and their record.
  const [claimedByMe, setClaimedByMe] = useState(false);
  const queryClient = useQueryClient();

  const spotQuery = useQuery({
    ...spotDetailQueryOptions(spotId),
    // A gone or claimed spot cannot come back by itself; stop asking (each successful read is a
    // logged view). Cancelling the claimer's record refreshes it.
    refetchInterval: (query) =>
      claimedByMe ||
      Boolean(query.state.data?.parkingSessionId) ||
      discoveryFailureKind(query.state.error) === 'not_found'
        ? false
        : 30_000,
    retry: false,
  });

  // Ownership: the public payload is privacy-sanitized, so read the caller's own record of the
  // spot; owners get the richer counters + owner status copy. The answer's owner flag spares the
  // reads for somebody else's spot.
  const { ownership, undecided, ownSpot, refetch: refetchOwnSpot } = useOwnSpot(
    spotId,
    spotQuery.data?.viewerOwnsSpot,
  );
  // Read only for the driver who claimed the spot: is the record that claimed it still running?
  const activeSession = useQuery({
    ...activeParkingSessionQueryOptions(),
    enabled: Boolean(spotQuery.data?.parkingSessionId),
  });

  // A 404 on a later poll means the spot was taken, expired or removed while it was open. The
  // query keeps its last data, which must not be shown as a free spot. Other errors keep it.
  const gone = useGone(spotQuery, spotId);
  const isOwnSpot = ownership === 'own';
  useEffect(() => {
    if (gone && isOwnSpot) {
      refetchOwnSpot();
    }
  }, [gone, isOwnSpot, refetchOwnSpot]);

  // Owner view falls back to /my-spots data when the public endpoint hides
  // non-discoverable states (pending/rejected are 404 for the public view).
  const answered: PublicSpot | null = (gone ? null : spotQuery.data) ?? ownSpot;
  const spot = answered && spotAt(answered, now);
  const photo = useSpotPhoto(spot ? spotId : null);
  const directions = spot !== null && canDriveTo(spot, ownership);
  const savedVehicle = useSavedVehicleType(directions);

  // An empty id never queries (the query is disabled); other ids the client refuses arrive as
  // INVALID_PATH_ID. Only a 404 means the spot is gone (#683).
  const load = useSteadyLoad(spotQuery, spotId);
  const waitsForOwner = useOwnerWait(gone, undecided);
  const answer = spotId.length === 0 ? 'invalid_link' : gone ? 'not_found' : load.state;
  const loadState = waitsForOwner ? 'loading' : answer;
  useLoadedNews(spot || claimedByMe ? 'ready' : loadState, spotId);
  const titleFocus = useTitleFocus();

  if (claimedByMe) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
        <EmptyState
          heading
          title={t('spot.claimed.title')}
          body={t('spot.claimed.body')}
          ctaLabel={t('spot.claimed.cta')}
          onCtaPress={backToMap}
        />
        <View style={styles.claimedSession}>
          <ActiveParkingSessionBanner />
        </View>
      </SafeAreaView>
    );
  }

  if (!spot) {
    if (loadState === 'loading') {
      return (
        <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
          <View style={styles.loading}>
            <Skeleton height={300} radius={0} />
            <View style={styles.loadingBody}>
              <Skeleton height={22} width="70%" />
              <Skeleton height={16} width="45%" />
              <Skeleton height={64} />
            </View>
          </View>
        </SafeAreaView>
      );
    }
    if (loadState === 'not_found' || loadState === 'invalid_link' || loadState === 'ready') {
      return (
        <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
          <EmptyState
            heading
            // Not twice: a press may have been refused with it, and no other answer came since.
            spoken={goneSaidOf !== spotQuery.dataUpdatedAt}
            title={t(loadState === 'invalid_link' ? 'spot.invalidLink' : 'spot.notFound')}
            ctaLabel={t('common.back')}
            onCtaPress={backToMap}
          />
          {gone && spotQuery.data && ownership === 'notOwn' ? <EndedSpotReport report={report} /> : null}
        </SafeAreaView>
      );
    }
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]}>
        {/* The CTA retries; this is the way back (#683 review). */}
        <ScreenHeader title="" onBack={backToMap} />
        <EmptyState
          heading
          spoken
          title={t(discoveryFailureCopyKey(loadState, 'spot.loadError'))}
          ctaLabel={t('map.state.retry')}
          onCtaPress={load.retry}
        />
      </SafeAreaView>
    );
  }

  // The countdown follows the status: a spot the viewer claimed keeps its stored expiry but is
  // taken, so it shows none.
  const live = isOpenSpot(spot);
  const fraction =
    live && spot.expiresAt ? remainingFraction(spot.createdAt, spot.expiresAt, now) : 0;
  const remaining = live && spot.expiresAt ? remainingMs(spot.expiresAt, now) : 0;
  const visual = statusVisual(spot.status, theme);
  // #811: the detail is where a driver checks the fit, so it names every size (no "+N").
  const chips = spotChips(spot, t, { allSizes: true, vehicle: savedVehicle });
  const isOwner = isOwnSpot;
  const dimmed = spot.status === 'FILLED' || spot.status === 'EXPIRED';
  const showActions = !isOwner && live;
  const warning = spotCommunityWarning(spot);
  // The driver whose parking record claimed the spot: it stays open for them, with that record.
  const claimerRecordId = !isOwner ? (spot.parkingSessionId ?? null) : null;
  const showEndedReport = dimmed && ownership === 'notOwn' && claimerRecordId === null;
  // A failed read of the record says nothing about whether it ended (review N5).
  const claimRecordUnknown =
    claimerRecordId !== null && activeSession.isError && activeSession.data === undefined;
  const claimRecordActive =
    claimerRecordId !== null &&
    (activeSession.isPending || activeSession.data?.id === claimerRecordId);
  const rejection = ownSpot?.rejection ?? spot.rejection ?? null;
  const structuredRejection = Boolean(isOwner && spot.status === 'REJECTED' && rejection);
  const migrationRejection = isLegacySystemMigrationRejection(rejection);
  const rejectionPresentation =
    rejection && spot.status === 'REJECTED'
      ? getRejectionPresentation({
          status: spot.status,
          code: rejection.code,
          source: rejection.source,
          serverMessage: rejection.message,
          moderatorNote: rejection.moderatorNote,
          t,
        })
      : null;
  const statusLabel =
    rejectionPresentation?.displayStatus ?? spotStatusLabel(spot, t);

  const ownerStatusCard = (() => {
    if (!isOwner) return null;
    if (spot.status === 'PENDING_VALIDATION') {
      return {
        icon: 'timer-sand-empty' as const,
        title: t('spot.pendingOwner.title'),
        body: t('spot.pendingOwner.body'),
        tone: colors.onSurfaceVariant,
        indeterminate: true,
      };
    }
    if (spot.status === 'PENDING_REVIEW') {
      return {
        icon: 'timer-sand' as const,
        title: t('spot.pendingReview.title'),
        body: t('spot.pendingReview.body'),
        tone: colors.tertiary,
        indeterminate: true,
      };
    }
    // Structured rejection metadata is rendered by DecisionCard instead.
    if (spot.status === 'REJECTED' && !rejection) {
      return {
        icon: 'close-circle-outline' as const,
        title: t('spot.rejected.title'),
        body: `${t('spot.rejected.body')} ${t('spot.rejected.penalty')}`,
        tone: colors.error,
        indeterminate: false,
      };
    }
    if (spot.status === 'REVIEW_FAILED') {
      // Deliberately not phrased as a rejection: the review never completed, which is
      // the platform's failure, so the owner is invited to resubmit rather than warned.
      return {
        icon: 'alert-circle-outline' as const,
        title: t('spot.reviewFailed.title'),
        body: `${t('spot.reviewFailed.body')} ${t('spot.reviewFailed.retry')}`,
        tone: colors.error,
        indeterminate: false,
      };
    }
    return null;
  })();

  return (
    <View style={[styles.safe, { backgroundColor: colors.background }]}>
      <ScrollView
        contentContainerStyle={[
          styles.scroll,
          { paddingBottom: insets.bottom + (showActions || showEndedReport ? 132 : 40) },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {/* Photo hero */}
        <View style={[styles.hero, { backgroundColor: colors.surfaceContainer3 }]}>
          <SpotPhoto
            uri={photo.data}
            linkFailed={photo.isError}
            onRetry={() => void photo.refetch()}
            style={styles.heroFallback}
            imageStyle={[styles.heroImage, dimmed && styles.dimmedImage]}
          />
          <View style={[styles.heroTop, { top: insets.top + 8 }]}>
            <Glass radius={999}>
              <IconButton
                icon="arrow-left"
                size={40}
                variant="glassless"
                accessibilityLabel={t('common.back')}
                onPress={backToMap}
              />
            </Glass>
            <Glass radius={999} contentStyle={styles.statusBadgeInner}>
              <MaterialCommunityIcons
                name={migrationRejection ? 'cog-outline' : visual.icon}
                size={14}
                color={migrationRejection ? colors.onSurfaceVariant : visual.fg}
              />
              <AppText
                variant="bodySm"
                color={migrationRejection ? colors.onSurfaceVariant : visual.fg}
              >
                {statusLabel}
              </AppText>
            </Glass>
          </View>
          {live && (
            <Glass radius={999} style={styles.heroRing} contentStyle={styles.heroRingInner}>
              <FreshnessRing fraction={fraction} size={48} strokeWidth={3}>
                <MaterialCommunityIcons name="clock-outline" size={15} color={colors.onSurfaceVariant} />
              </FreshnessRing>
              <CountdownText remainingMs={remaining} fraction={fraction} variant="titleMd" />
            </Glass>
          )}
        </View>

        <View style={styles.body}>
          {structuredRejection && (
            <View style={styles.ownerCard}>
              <DecisionCard rejection={rejection} status={spot.status} />
            </View>
          )}

          {ownerStatusCard && (
            <Card tone={spot.status === 'REJECTED' ? 0 : 1} style={styles.ownerCard}>
              <View style={styles.ownerCardRow}>
                {ownerStatusCard.indeterminate ? (
                  <FreshnessRing fraction={null} size={40} strokeWidth={2.5}>
                    <MaterialCommunityIcons name={ownerStatusCard.icon} size={16} color={ownerStatusCard.tone} />
                  </FreshnessRing>
                ) : (
                  <MaterialCommunityIcons name={ownerStatusCard.icon} size={26} color={ownerStatusCard.tone} />
                )}
                <View style={styles.ownerCardLabels}>
                  <AppText variant="titleMd">{ownerStatusCard.title}</AppText>
                  <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                    {ownerStatusCard.body}
                  </AppText>
                </View>
              </View>
            </Card>
          )}

          {claimerRecordId !== null && (
            <Card tone={1} style={styles.ownerCard}>
              <AppText variant="titleMd" testID="spot-claimed-by-viewer">
                {t('spot.claimed.title')}
              </AppText>
              {claimRecordUnknown ? (
                <>
                  <SpokenText
                    variant="bodySm"
                    color={colors.error}
                    testID="spot-claimed-record-failed"
                  >
                    {t('spot.claimed.recordFailed')}
                  </SpokenText>
                  <Button
                    label={t('common.retry')}
                    variant="tonal"
                    size="sm"
                    icon="refresh"
                    onPress={() => void activeSession.refetch()}
                  />
                </>
              ) : claimRecordActive ? (
                <>
                  <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                    {t('spot.claimed.body')}
                  </AppText>
                  <ActiveParkingSessionBanner />
                </>
              ) : (
                <>
                  <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                    {t('spot.claimed.ended')}
                  </AppText>
                  <Button
                    label={t('spot.claimed.historyCta')}
                    variant="tonal"
                    size="sm"
                    icon="history"
                    onPress={() => router.push('/(main)/profile/parking-history')}
                  />
                </>
              )}
            </Card>
          )}

          {(spot.status === 'SUSPICIOUS' || (dimmed && claimerRecordId === null)) && (
            <Badge
              label={
                spot.status === 'SUSPICIOUS'
                  ? t(warning ? `spot.warning.${warning}` : 'spot.suspicious.body')
                  : spot.status === 'FILLED'
                    ? t('spot.filled.body')
                    : t(isWithdrawnByOwner(spot) ? 'spot.withdrawn.body' : 'spot.expired.body')
              }
              icon={visual.icon}
              fg={visual.fg}
              bg={visual.bg}
            />
          )}
          {isOwner && <RejectionFollowUp spot={{ id: spot.id, status: spot.status, rejection }} />}

          <AppText {...titleFocus} variant="headlineMd">
            {spotTitle(spot, t)}
          </AppText>

          {live && (
            <View style={styles.countdownBlock}>
              <AppText variant="countdownLg" tabular>
                {t('spot.remaining', { time: formatCountdown(remaining) })}
              </AppText>
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {t('spot.countdownSub')}
              </AppText>
            </View>
          )}
          {directions && <SpotDirectionsButton spot={spot} />}
          {isOwner && canWithdraw(spot) && <WithdrawSpotButton spot={spot} />}

          <View style={styles.chips}>
            {chips.map((chip) => (
              <Chip
                key={chip.key}
                icon={chip.icon}
                label={chip.label}
                selected={chip.selected}
                numberOfLines={2}
              />
            ))}
          </View>
          <AppText variant="labelSm" color={colors.onSurfaceVariant}>
            {t('legal.advisory')}
          </AppText>

          {spot.description ? <AppText variant="bodyLg">{spot.description}</AppText> : null}

          {/* Community signal — honest timeline from real lifecycle facts. */}
          <Card tone={1} style={styles.signalCard}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('spot.communitySignal')}
            </AppText>
            <TimelineRow
              icon="camera-outline"
              title={t('spot.timeline.shared')}
              time={formatMoment(spot.createdAt, now, locale)}
              color={colors.primary}
              first
            />
            {spot.status === 'VERIFIED' && (
              <TimelineRow
                icon="check-decagram-outline"
                title={t('spot.timeline.verified')}
                time={formatMoment(spot.updatedAt, now, locale)}
                color={colors.secondary}
              />
            )}
            {isOwner && ownSpot && (
              <View style={styles.ownerCounters}>
                <Chip
                  icon="check-circle-outline"
                  label={countLabel(t, 'spot.verifications', ownSpot.verificationCount)}
                  size="sm"
                />
                <Chip
                  icon="chart-arc"
                  label={t('mySpots.confidence', { percent: confidencePercent(ownSpot.confidenceScore) })}
                  size="sm"
                />
                {ownSpot.filledReportCount > 0 && (
                  <Chip
                    icon="car-off"
                    label={t('mySpots.filledReports', { count: ownSpot.filledReportCount })}
                    size="sm"
                  />
                )}
              </View>
            )}
          </Card>

          {/* Location mini-map */}
          <View style={styles.miniMapWrap}>
            <MapSurface
              initialCenter={{ lat: spot.latitude, lng: spot.longitude }}
              initialZoom={DETAIL_ZOOM}
              interactiveSpots={false}
              interactive={false}
              onReady={undefined}
              style={styles.miniMap}
            />
            <View pointerEvents="none" style={styles.miniMapPin}>
              <MaterialCommunityIcons name="map-marker" size={34} color={colors.primary} />
            </View>
          </View>
          {spot.addressText ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {spot.addressText}
            </AppText>
          ) : null}
        </View>
      </ScrollView>

      {/* Sticky glass action bar */}
      {showActions && (
        <View style={[styles.actionBarWrap, { paddingBottom: insets.bottom + 10 }]}>
          <Glass radius={radiusTokens.sheet} contentStyle={styles.actionBarInner}>
            <SpotActions
              spotId={spot.id}
              variant="bar"
              position={{ latitude: spot.latitude, longitude: spot.longitude }}
              viewerOwnsSpot={spot.viewerOwnsSpot}
              communityWarning={spot.communityWarning}
              report={report}
              onRefused={onRefused}
              onClaimed={(claimed) => {
                if (claimed?.parkingSessionId) {
                  queryClient.setQueryData(parkingKeys.spot(spotId), claimed);
                } else {
                  setClaimedByMe(true);
                }
              }}
            />
          </Glass>
        </View>
      )}
      {showEndedReport ? (
        <View style={[styles.actionBarWrap, { paddingBottom: insets.bottom + 10 }]}>
          <Glass radius={radiusTokens.sheet} contentStyle={styles.actionBarInner}>
            <EndedSpotReport report={report} />
          </Glass>
        </View>
      ) : null}
    </View>
  );
}

function TimelineRow({
  icon,
  title,
  time,
  color,
  first,
}: {
  icon: React.ComponentProps<typeof MaterialCommunityIcons>['name'];
  title: string;
  time: string;
  color: string;
  first?: boolean;
}) {
  const theme = useTheme();
  return (
    <View style={styles.timelineRow}>
      <View style={styles.timelineRail}>
        {!first && <View style={[styles.timelineLine, { backgroundColor: theme.colors.outlineVariant }]} />}
        <View style={[styles.timelineNode, { borderColor: color, backgroundColor: theme.colors.surface }]}>
          <MaterialCommunityIcons name={icon} size={13} color={color} />
        </View>
      </View>
      <View style={styles.timelineText}>
        <AppText variant="bodyMd" style={styles.timelineTitle}>
          {title}
        </AppText>
        <AppText variant="bodySm" tabular color={theme.colors.onSurfaceVariant}>
          {time}
        </AppText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { flex: 1 },
  loadingBody: { padding: 20, gap: 14 },
  claimedSession: { paddingHorizontal: 20 },
  scroll: {},
  hero: { height: 300 },
  heroImage: { width: '100%', height: '100%' },
  dimmedImage: { opacity: 0.55 },
  heroFallback: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  heroTop: {
    position: 'absolute',
    left: 12,
    right: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  statusBadgeInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  heroRing: { position: 'absolute', right: 12, bottom: 12 },
  heroRingInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingLeft: 6,
    paddingRight: 14,
    paddingVertical: 6,
  },
  body: { padding: 20, gap: 14 },
  ownerCard: { gap: 12 },
  ownerCardRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  ownerCardLabels: { flex: 1, gap: 2 },
  countdownBlock: { gap: 2 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  signalCard: { gap: 10 },
  ownerCounters: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 4 },
  timelineRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  timelineRail: { width: 24, alignItems: 'center' },
  timelineLine: { position: 'absolute', top: -18, bottom: 18, width: 2 },
  timelineNode: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // A date with its time goes under the title when a large text leaves no room beside it.
  timelineText: { flex: 1, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10 },
  timelineTitle: { flexGrow: 1 },
  miniMapWrap: { height: 160, borderRadius: 16, overflow: 'hidden' },
  miniMap: { flex: 1 },
  miniMapPin: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionBarWrap: { position: 'absolute', left: 12, right: 12, bottom: 0 },
  actionBarInner: { paddingHorizontal: 14, paddingVertical: 12 },
});
