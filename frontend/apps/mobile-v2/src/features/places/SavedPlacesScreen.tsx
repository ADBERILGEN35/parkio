import { useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueries, useQuery, type UseMutationResult } from '@tanstack/react-query';
import type { SavedPlace } from '@parkio/types';
import { resolveHomePlace, resolveWorkPlace, savedPlaceTitle } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { IconButton } from '@/components/ui/IconButton';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { appConfig } from '@/config/env';
import { municipalFacilityDetailQueryOptions } from '@/data/query-options/parking';
import {
  favouriteDestinationsQueryOptions,
  favouriteParkingQueryOptions,
  recentDestinationsQueryOptions,
  recentParkingQueryOptions,
  savedPlacesQueryOptions,
} from '@/data/query-options/places';
import { DestinationSearchSheet } from '@/features/smart-parking-assistant/DestinationSearchSheet';
import { useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { useTheme } from '@/theme/ThemeProvider';
import { savedPlaceFailure, type SavedPlaceFailure } from './savedPlaceFailure';
import { useSavedPlaceActions } from './useSavedPlaceActions';

type Picker = 'HOME' | 'WORK' | 'FAVOURITE' | null;
type Confirm =
  | { kind: 'removeHome' | 'removeWork'; place: SavedPlace }
  | { kind: 'clearRecentDestinations' | 'clearRecentParking' }
  | null;
type Notice = { tone: 'success' | 'error'; message: string } | null;

/** Facility detail reads in flight at once: the gateway allows bursts of 20 (#684 review). */
export const FACILITY_LOOKUPS_AT_ONCE = 4;

const PICKER_TITLE: Record<Exclude<Picker, null>, TranslationKey> = {
  HOME: 'savedPlaces.pickHome',
  WORK: 'savedPlaces.pickWork',
  FAVOURITE: 'savedPlaces.pickFavourite',
};
const PICKER_DONE: Record<Exclude<Picker, null>, TranslationKey> = {
  HOME: 'savedPlaces.homeSaved',
  WORK: 'savedPlaces.workSaved',
  FAVOURITE: 'savedPlaces.favouriteAdded',
};
const CONFIRM_TITLE: Record<NonNullable<Confirm>['kind'], TranslationKey> = {
  removeHome: 'savedPlaces.confirmRemoveHome',
  removeWork: 'savedPlaces.confirmRemoveWork',
  clearRecentDestinations: 'savedPlaces.confirmClearRecentDestinations',
  clearRecentParking: 'savedPlaces.confirmClearRecentParking',
};
const FAILURE_COPY: Record<SavedPlaceFailure, TranslationKey> = {
  favouriteLimit: 'savedPlaces.favouriteLimit',
  alreadyGone: 'savedPlaces.alreadyGone',
  failed: 'savedPlaces.failed',
};

/** A list read that failed: says so and offers to read it again, instead of showing nothing. */
function LoadFailed({
  message,
  onRetry,
  testID,
}: {
  message: string;
  onRetry: () => void;
  testID: string;
}) {
  const t = useT();
  const { colors } = useTheme();
  return (
    <View style={styles.loadFailed} testID={testID}>
      <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.rowText}>
        {message}
      </AppText>
      <Button label={t('savedPlaces.retry')} size="sm" variant="tonal" onPress={onRetry} />
    </View>
  );
}

function Row({ title, subtitle, children }: { title: string; subtitle?: string | null; children: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <AppText variant="bodyMd">{title}</AppText>
        {subtitle ? (
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {subtitle}
          </AppText>
        ) : null}
      </View>
      <View style={styles.rowActions}>{children}</View>
    </View>
  );
}

/**
 * Saved places (#684): set or remove home and work, add and remove favourite places, remove
 * favourite parking, and clear recent places, on the endpoints the assistant reads. Removing home
 * or work and clearing recents ask first, as parking history does.
 */
export function SavedPlacesScreen({
  smartReturnEnabled = appConfig.features.smartReturn,
}: {
  smartReturnEnabled?: boolean;
} = {}) {
  const t = useT();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const actions = useSavedPlaceActions();
  const saved = useQuery(savedPlacesQueryOptions());
  const favourites = useQuery(favouriteDestinationsQueryOptions());
  const favouriteParking = useQuery(favouriteParkingQueryOptions());
  const recentDestinations = useQuery(recentDestinationsQueryOptions());
  const recentParking = useQuery(recentParkingQueryOptions());
  // Only the reads within FACILITY_LOOKUPS_AT_ONCE of the first unfinished one run, so at most
  // that many are in flight. A favourite is the user's own, so it is named even with municipal
  // discovery off, as in the quick actions.
  const [firstUnfinished, setFirstUnfinished] = useState(0);
  const facilities = useQueries({
    queries: (favouriteParking.data ?? []).map((favourite, index) => ({
      ...municipalFacilityDetailQueryOptions(favourite.targetId),
      enabled: index < firstUnfinished + FACILITY_LOOKUPS_AT_ONCE,
      retry: false,
    })),
  });
  const pendingAt = facilities.findIndex((query) => query.isPending);
  const nextFirstUnfinished = pendingAt === -1 ? facilities.length : pendingAt;
  // Moves the window as reads finish; React re-renders before committing (no effect needed).
  if (nextFirstUnfinished !== firstUnfinished) setFirstUnfinished(nextFirstUnfinished);
  const [picker, setPicker] = useState<Picker>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  // One message at a time, above the list so it stays in view.
  const [notice, setNotice] = useState<Notice>(null);

  const show = (next: NonNullable<Notice>) => {
    setNotice(next);
    // Android reads the live region below. iOS has no live regions, so announce it there.
    if (Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(next.message);
  };

  function run<TVariables>(
    mutation: UseMutationResult<unknown, unknown, TVariables>,
    variables: TVariables,
    successKey: TranslationKey,
  ) {
    setNotice(null);
    mutation.mutate(variables, {
      onSuccess: () => show({ tone: 'success', message: t(successKey) }),
      onError: (error) => show({ tone: 'error', message: t(FAILURE_COPY[savedPlaceFailure(error)]) }),
    });
  }

  const onConfirm = (current: NonNullable<Confirm>) => {
    setConfirm(null);
    if (current.kind === 'removeHome' || current.kind === 'removeWork') {
      run(
        actions.removeSavedPlace,
        current.place.id,
        current.kind === 'removeHome' ? 'savedPlaces.homeRemoved' : 'savedPlaces.workRemoved',
      );
    } else if (current.kind === 'clearRecentDestinations') {
      run(actions.clearRecentDestinations, undefined, 'savedPlaces.recentDestinationsCleared');
    } else {
      run(actions.clearRecentParking, undefined, 'savedPlaces.recentParkingCleared');
    }
  };

  const home = resolveHomePlace(saved.data);
  const work = resolveWorkPlace(saved.data);

  const names = { HOME: t('savedPlaces.home'), WORK: t('savedPlaces.work') };

  const savedPlaceRow = (kind: 'HOME' | 'WORK', place: SavedPlace | null) => (
    <Row
      title={names[kind]}
      subtitle={
        saved.isPending
          ? t('savedPlaces.loading')
          : saved.isError
            ? t('savedPlaces.loadFailed')
            : place
              ? savedPlaceTitle(place, names)
              : t('savedPlaces.notSet')
      }
    >
      {saved.isError ? (
        <Button
          label={t('savedPlaces.retry')}
          size="sm"
          variant="tonal"
          onPress={() => void saved.refetch()}
        />
      ) : (
        <>
          <Button
            label={t(place ? 'savedPlaces.change' : 'savedPlaces.set')}
            size="sm"
            variant="tonal"
            disabled={!saved.isSuccess}
            testID={`saved-places-set-${kind.toLowerCase()}`}
            onPress={() => setPicker(kind)}
          />
          {place ? (
            <IconButton
              icon="trash-can-outline"
              size={40}
              variant="glassless"
              accessibilityLabel={t(kind === 'HOME' ? 'savedPlaces.removeHome' : 'savedPlaces.removeWork')}
              disabled={actions.removeSavedPlace.isPending}
              onPress={() => setConfirm({ kind: kind === 'HOME' ? 'removeHome' : 'removeWork', place })}
            />
          ) : null}
        </>
      )}
    </Row>
  );

  const clearing = confirm?.kind === 'clearRecentDestinations' || confirm?.kind === 'clearRecentParking';

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('savedPlaces.title')} />
      <View
        accessibilityLiveRegion="polite"
        testID="saved-places-notice-region"
        style={notice ? styles.notice : undefined}
      >
        {notice ? (
          <AppText
            variant="bodySm"
            color={notice.tone === 'error' ? colors.error : colors.onSurface}
            testID="saved-places-notice"
          >
            {notice.message}
          </AppText>
        ) : null}
      </View>
      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}>
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {t('savedPlaces.description')}
        </AppText>

        <Card style={styles.card}>
          {savedPlaceRow('HOME', home)}
          {savedPlaceRow('WORK', work)}
        </Card>

        <Card style={styles.card}>
          <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
            {t('savedPlaces.favourites')}
          </AppText>
          {(favourites.data ?? []).map((favourite) => (
            <Row key={favourite.id} title={favourite.label} subtitle={favourite.subtitle}>
              <IconButton
                icon="trash-can-outline"
                size={40}
                variant="glassless"
                accessibilityLabel={t('savedPlaces.removeFavourite', { label: favourite.label })}
                disabled={actions.removeFavouriteDestination.isPending}
                onPress={() =>
                  run(actions.removeFavouriteDestination, favourite.id, 'savedPlaces.favouriteRemoved')
                }
              />
            </Row>
          ))}
          {favourites.isSuccess && favourites.data.length === 0 ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {t('savedPlaces.favouritesEmpty')}
            </AppText>
          ) : null}
          {favourites.isError ? (
            <LoadFailed
              message={t('savedPlaces.favouritesLoadFailed')}
              onRetry={() => void favourites.refetch()}
              testID="saved-places-favourites-failed"
            />
          ) : null}
          <Button
            label={t('savedPlaces.addFavourite')}
            size="sm"
            variant="tonal"
            onPress={() => setPicker('FAVOURITE')}
          />
        </Card>

        <Card style={styles.card}>
          <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
            {t('savedPlaces.favouriteParking')}
          </AppText>
          {(favouriteParking.data ?? []).map((favourite, index) => {
            const facility = facilities[index]?.data;
            const name = facility?.displayName ?? facility?.operatorName ?? t('savedPlaces.parkingFallback');
            return (
              <Row key={favourite.id} title={name} subtitle={facility?.addressText ?? null}>
                <IconButton
                  icon="trash-can-outline"
                  size={40}
                  variant="glassless"
                  accessibilityLabel={t('savedPlaces.removeFavourite', { label: name })}
                  disabled={actions.removeFavouriteParking.isPending}
                  onPress={() =>
                    run(actions.removeFavouriteParking, favourite.targetId, 'savedPlaces.favouriteRemoved')
                  }
                />
              </Row>
            );
          })}
          {favouriteParking.isError ? (
            <LoadFailed
              message={t('savedPlaces.favouriteParkingLoadFailed')}
              onRetry={() => void favouriteParking.refetch()}
              testID="saved-places-favourite-parking-failed"
            />
          ) : null}
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {t('savedPlaces.favouriteParkingHint')}
          </AppText>
        </Card>

        <Card style={styles.card}>
          <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
            {t('savedPlaces.recents')}
          </AppText>
          {recentDestinations.isError || recentParking.isError ? (
            <LoadFailed
              message={t('savedPlaces.recentsLoadFailed')}
              onRetry={() => {
                if (recentDestinations.isError) void recentDestinations.refetch();
                if (recentParking.isError) void recentParking.refetch();
              }}
              testID="saved-places-recents-failed"
            />
          ) : null}
          <Button
            label={t('savedPlaces.clearRecentDestinations', { count: recentDestinations.data?.length ?? 0 })}
            size="sm"
            variant="tonal"
            disabled={!recentDestinations.data?.length || actions.clearRecentDestinations.isPending}
            onPress={() => setConfirm({ kind: 'clearRecentDestinations' })}
          />
          <Button
            label={t('savedPlaces.clearRecentParking', { count: recentParking.data?.length ?? 0 })}
            size="sm"
            variant="tonal"
            disabled={!recentParking.data?.length || actions.clearRecentParking.isPending}
            onPress={() => setConfirm({ kind: 'clearRecentParking' })}
          />
        </Card>
      </ScrollView>

      <DestinationSearchSheet
        open={picker !== null}
        title={picker ? t(PICKER_TITLE[picker]) : undefined}
        onClose={() => setPicker(null)}
        onSelect={(item) => {
          if (!picker) return;
          const kind = picker;
          // The sheet closes either way, so the result above the list is seen.
          setPicker(null);
          if (kind === 'HOME') run(actions.setHome, item, PICKER_DONE[kind]);
          else if (kind === 'WORK') run(actions.setWork, item, PICKER_DONE[kind]);
          else run(actions.addFavouriteDestination, item.destination, PICKER_DONE[kind]);
        }}
      />

      <ConfirmModal
        visible={confirm !== null}
        title={confirm ? t(CONFIRM_TITLE[confirm.kind]) : ''}
        body={
          confirm?.kind === 'removeHome' && smartReturnEnabled
            ? t('savedPlaces.confirmRemoveHomeSmartReturn')
            : undefined
        }
        confirmLabel={t(clearing ? 'savedPlaces.clear' : 'savedPlaces.remove')}
        cancelLabel={t('savedPlaces.cancel')}
        confirmVariant="destructive"
        onConfirm={() => {
          if (confirm) onConfirm(confirm);
        }}
        onCancel={() => setConfirm(null)}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  notice: { paddingHorizontal: 16, paddingTop: 8 },
  scroll: { padding: 16, gap: 16 },
  card: { gap: 8 },
  loadFailed: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  rowText: { flex: 1, gap: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
