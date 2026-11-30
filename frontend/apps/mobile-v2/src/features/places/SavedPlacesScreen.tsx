import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQueries, useQuery } from '@tanstack/react-query';
import type { SavedPlace } from '@parkio/types';
import { resolveHomePlace, resolveWorkPlace } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { IconButton } from '@/components/ui/IconButton';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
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
import { useSavedPlaceActions } from './useSavedPlaceActions';

type Picker = 'HOME' | 'WORK' | 'FAVOURITE' | null;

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
 * favourite parking, and clear recent places, on the endpoints the assistant reads.
 */
export function SavedPlacesScreen() {
  const t = useT();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const actions = useSavedPlaceActions();
  const saved = useQuery(savedPlacesQueryOptions());
  const favourites = useQuery(favouriteDestinationsQueryOptions());
  const favouriteParking = useQuery(favouriteParkingQueryOptions());
  const recentDestinations = useQuery(recentDestinationsQueryOptions());
  const recentParking = useQuery(recentParkingQueryOptions());
  const facilities = useQueries({
    queries: (favouriteParking.data ?? []).map((favourite) => ({
      ...municipalFacilityDetailQueryOptions(favourite.targetId),
      // As in the quick actions: a favourite is the user's own, so name it even with
      // municipal discovery off.
      enabled: favourite.targetId.length > 0,
      retry: false,
    })),
  });
  const [picker, setPicker] = useState<Picker>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const report = (message: TranslationKey) => ({
    onSuccess: () => setNotice(t(message)),
    onError: () => setNotice(t('savedPlaces.failed')),
  });
  const home = resolveHomePlace(saved.data);
  const work = resolveWorkPlace(saved.data);

  const savedPlaceRow = (kind: 'HOME' | 'WORK', place: SavedPlace | null) => (
    <Row
      title={t(kind === 'HOME' ? 'savedPlaces.home' : 'savedPlaces.work')}
      subtitle={place ? place.label : t('savedPlaces.notSet')}
    >
      <Button
        label={t(place ? 'savedPlaces.change' : 'savedPlaces.set')}
        size="sm"
        variant="tonal"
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
          onPress={() =>
            actions.removeSavedPlace.mutate(
              place.id,
              report(kind === 'HOME' ? 'savedPlaces.homeRemoved' : 'savedPlaces.workRemoved'),
            )
          }
        />
      ) : null}
    </Row>
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('savedPlaces.title')} />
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
                  actions.removeFavouriteDestination.mutate(
                    favourite.id,
                    report('savedPlaces.favouriteRemoved'),
                  )
                }
              />
            </Row>
          ))}
          {favourites.isSuccess && favourites.data.length === 0 ? (
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {t('savedPlaces.favouritesEmpty')}
            </AppText>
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
                    actions.removeFavouriteParking.mutate(
                      favourite.targetId,
                      report('savedPlaces.favouriteRemoved'),
                    )
                  }
                />
              </Row>
            );
          })}
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {t('savedPlaces.favouriteParkingHint')}
          </AppText>
        </Card>

        <Card style={styles.card}>
          <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
            {t('savedPlaces.recents')}
          </AppText>
          <Button
            label={t('savedPlaces.clearRecentDestinations', { count: recentDestinations.data?.length ?? 0 })}
            size="sm"
            variant="tonal"
            disabled={!recentDestinations.data?.length || actions.clearRecentDestinations.isPending}
            onPress={() =>
              actions.clearRecentDestinations.mutate(undefined, report('savedPlaces.recentDestinationsCleared'))
            }
          />
          <Button
            label={t('savedPlaces.clearRecentParking', { count: recentParking.data?.length ?? 0 })}
            size="sm"
            variant="tonal"
            disabled={!recentParking.data?.length || actions.clearRecentParking.isPending}
            onPress={() =>
              actions.clearRecentParking.mutate(undefined, report('savedPlaces.recentParkingCleared'))
            }
          />
        </Card>

        {notice ? (
          <AppText variant="bodySm" accessibilityLiveRegion="polite" testID="saved-places-notice">
            {notice}
          </AppText>
        ) : null}
      </ScrollView>

      <DestinationSearchSheet
        open={picker !== null}
        title={picker ? t(PICKER_TITLE[picker]) : undefined}
        onClose={() => setPicker(null)}
        onSelect={(item) => {
          if (!picker) return;
          const kind = picker;
          const mutation =
            kind === 'HOME' ? actions.setHome : kind === 'WORK' ? actions.setWork : actions.addFavouriteDestination;
          // The sheet closes either way, so the result below it is seen.
          setPicker(null);
          mutation.mutate(item.destination, report(PICKER_DONE[kind]));
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  scroll: { padding: 16, gap: 16 },
  card: { gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 4 },
  rowText: { flex: 1, gap: 2 },
  rowActions: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
