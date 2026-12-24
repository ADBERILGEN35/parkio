import { useMemo, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useQuery } from '@tanstack/react-query';
import type { LatLng } from '@parkio/geo';
import type {
  DestinationSearchItem,
  DestinationSearchSource,
  SavedPlaceKind,
} from '@parkio/types';
import { composeDestinationSearch } from '@parkio/validation';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spoken, SpokenText } from '@/components/ui/Spoken';
import { sentences } from '@/components/ui/announce';
import {
  favouriteDestinationsQueryOptions,
  recentDestinationsQueryOptions,
  savedPlacesQueryOptions,
} from '@/data/query-options/places';
import {
  discoveryFailureCopyKey,
  discoveryFailureKind,
  discoveryLoadState,
} from '@/features/map/discoveryQueryState';
import { usePlaceSearch } from '@/features/map/hooks';
import { OnlyCarParksNote } from '@/features/places/OnlyCarParksNote';
import { PLACE_QUERY_MAX_LENGTH } from '@/features/places/placeQueryLimits';
import { useT } from '@/i18n/LocaleProvider';
import type { TranslationKey } from '@/i18n/translations';
import { placeRows } from '@/lib/placeText';
import { fonts } from '@/theme/tokens';
import { useTheme } from '@/theme/ThemeProvider';

const GEOCODE_MIN = 3;

export type DestinationSearchSheetProps = {
  open: boolean;
  onClose: () => void;
  onSelect: (item: DestinationSearchItem) => void;
  /** The centre of the map in view: places around it come first. */
  near?: LatLng | null;
  /** What the pick is for, e.g. saving home (#684); replaces the search title. */
  title?: string;
  /** A pick is being saved: the rows wait for it (MMAP-20). */
  busy?: boolean;
};

function sourceSectionKey(source: DestinationSearchSource): TranslationKey {
  switch (source) {
    case 'SAVED_PLACE':
      return 'assistant.sections.saved';
    case 'FAVOURITE_DESTINATION':
      return 'assistant.sections.favourites';
    case 'RECENT_DESTINATION':
      return 'assistant.sections.recents';
    case 'GEOCODING':
    default:
      return 'assistant.sections.geocoding';
  }
}

function kindLabelKey(kind: SavedPlaceKind | null | undefined): TranslationKey | null {
  if (kind === 'HOME') return 'assistant.kinds.home';
  if (kind === 'WORK') return 'assistant.kinds.work';
  if (kind === 'CUSTOM') return 'assistant.kinds.custom';
  return null;
}

function sourceBadgeKey(item: DestinationSearchItem): TranslationKey | null {
  if (item.source === 'FAVOURITE_DESTINATION' || item.alsoFavourite) {
    return 'assistant.kinds.favourite';
  }
  if (item.source === 'RECENT_DESTINATION' || item.alsoRecent) {
    return 'assistant.kinds.recent';
  }
  return null;
}

function rowIcon(item: DestinationSearchItem): keyof typeof MaterialCommunityIcons.glyphMap {
  if (item.savedPlaceKind === 'HOME') return 'home-outline';
  if (item.savedPlaceKind === 'WORK') return 'briefcase-outline';
  if (item.source === 'FAVOURITE_DESTINATION' || item.alsoFavourite) return 'star-outline';
  if (item.source === 'RECENT_DESTINATION' || item.alsoRecent) return 'history';
  return 'map-marker-outline';
}

export function DestinationSearchSheet({
  open,
  onClose,
  onSelect,
  near,
  title,
  busy = false,
}: DestinationSearchSheetProps) {
  // Remount body when opened so draft query resets without effect setState.
  return (
    <Modal
      visible={open}
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      {open ? (
        <DestinationSearchBody
          onClose={onClose}
          onSelect={onSelect}
          near={near}
          title={title}
          busy={busy}
        />
      ) : null}
    </Modal>
  );
}

function DestinationSearchBody({
  onClose,
  onSelect,
  near,
  title,
  busy,
}: {
  onClose: () => void;
  onSelect: (item: DestinationSearchItem) => void;
  near?: LatLng | null;
  title?: string;
  busy: boolean;
}) {
  const t = useT();
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const [query, setQuery] = useState('');

  const saved = useQuery({ ...savedPlacesQueryOptions(), enabled: true });
  const favourites = useQuery({ ...favouriteDestinationsQueryOptions(), enabled: true });
  const recents = useQuery({ ...recentDestinationsQueryOptions(), enabled: true });
  const places = usePlaceSearch(query, near);

  const geocodingResults = useMemo(
    () =>
      // Repeated provider hits are one row (VM-N3).
      placeRows(places.data ?? [], t('assistant.titleFallback.offStreet')).map(({ place, line }) => ({
        label: place.primary,
        latitude: place.lat,
        longitude: place.lng,
        placeIdentity: null,
        subtitle: line || null,
      })),
    [places.data, t],
  );

  const composed = useMemo(
    () =>
      composeDestinationSearch({
        query,
        savedPlaces: saved.data ?? [],
        savedPlaceNames: { HOME: t('assistant.kinds.home'), WORK: t('assistant.kinds.work') },
        favouriteDestinations: favourites.data ?? [],
        recentDestinations: recents.data ?? [],
        geocodingResults,
        geocodeMinLength: GEOCODE_MIN,
      }),
    [favourites.data, geocodingResults, query, recents.data, saved.data, t],
  );

  const loadState = discoveryLoadState(places);
  const showGeocodeLoading =
    query.trim().length >= GEOCODE_MIN && (places.isFetching || loadState === 'loading');
  // A place search that failed is not "nothing found" (MMAP-20, E2E-M1-10): say so, offer a retry.
  // So is one that waits for a connection.
  const waitsForNetwork = loadState === 'offline';
  const geocodeFailed =
    query.trim().length >= GEOCODE_MIN &&
    !showGeocodeLoading &&
    !places.data &&
    (places.isError || waitsForNetwork);
  const emptyActive =
    query.trim().length >= GEOCODE_MIN &&
    !showGeocodeLoading &&
    !geocodeFailed &&
    composed.items.length === 0;

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: colors.surface, paddingTop: insets.top }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={styles.header}>
        <AppText variant="titleMd" accessibilityRole="header">
          {title ?? t('assistant.searchTitle')}
        </AppText>
        <IconButton
          icon="close"
          size={40}
          variant="glassless"
          accessibilityLabel={t('common.close')}
          onPress={onClose}
        />
      </View>

      <View
        style={[
          styles.inputRow,
          { backgroundColor: colors.surfaceContainer2, borderColor: colors.controlBorder },
        ]}
      >
        <MaterialCommunityIcons name="magnify" size={20} color={colors.onSurfaceVariant} />
        <TextInput
          value={query}
          onChangeText={setQuery}
          placeholder={t('assistant.searchPlaceholder')}
          placeholderTextColor={colors.outline}
          maxLength={PLACE_QUERY_MAX_LENGTH}
          style={[styles.input, { color: colors.onSurface, fontFamily: fonts.regular }]}
          autoFocus
          returnKeyType="search"
          accessibilityLabel={t('assistant.searchPlaceholder')}
          testID="assistant-destination-search"
        />
        {query.length > 0 ? (
          <IconButton
            icon="close"
            size={32}
            variant="glassless"
            accessibilityLabel={t('common.close')}
            onPress={() => setQuery('')}
          />
        ) : null}
      </View>

      {showGeocodeLoading ? (
        <View style={styles.loadingBlock}>
          <Skeleton height={48} radius={12} />
          <Skeleton height={48} radius={12} />
        </View>
      ) : null}

      {geocodeFailed ? (
        <View style={styles.failure}>
          <SpokenText variant="bodyMd" color={colors.onSurface}>
            {t(discoveryFailureCopyKey(
                waitsForNetwork ? 'offline' : discoveryFailureKind(places.error),
                'map.search.error',
              ),
            )}
          </SpokenText>
          <Button
            label={t('map.state.retry')}
            size="sm"
            variant="tonal"
            testID="assistant-destination-search-retry"
            onPress={() => void places.refetch()}
          />
        </View>
      ) : null}

      {emptyActive ? (
        <Spoken
          style={styles.empty}
          message={sentences(t('assistant.searchEmpty'), t('map.search.checkSpelling'))}
        >
          <AppText variant="bodyMd">{t('assistant.searchEmpty')}</AppText>
          <AppText variant="bodyMd" color={colors.onSurfaceVariant}>
            {t('map.search.checkSpelling')}
          </AppText>
        </Spoken>
      ) : null}

      <FlatList
        data={composed.items}
        keyExtractor={(item, index) => `${item.source}:${item.destination.label}:${index}`}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        ListHeaderComponent={
          places.onlyCarParks && query.trim().length >= GEOCODE_MIN && !places.isFetching ? (
            <OnlyCarParksNote onRetry={() => void places.refetch()} />
          ) : null
        }
        renderItem={({ item, index }) => {
          const prev = composed.items[index - 1];
          const showSection = !prev || prev.source !== item.source;
          const kindKey = kindLabelKey(item.savedPlaceKind);
          const badgeKey = sourceBadgeKey(item);
          const context = kindKey ? t(kindKey) : badgeKey ? t(badgeKey) : t(sourceSectionKey(item.source));
          const a11y = `${item.destination.label}. ${context}`;

          return (
            <View>
              {showSection ? (
                <AppText
                  variant="labelSm"
                  color={colors.onSurfaceVariant}
                  style={styles.section}
                  accessibilityRole="header"
                >
                  {t(sourceSectionKey(item.source))}
                </AppText>
              ) : null}
              <Pressable
                onPress={() => onSelect(item)}
                disabled={busy}
                accessibilityRole="button"
                accessibilityState={{ disabled: busy }}
                accessibilityLabel={a11y}
                style={({ pressed }) => [
                  styles.row,
                  { backgroundColor: pressed ? colors.surfaceContainer2 : 'transparent' },
                ]}
              >
                <MaterialCommunityIcons name={rowIcon(item)} size={22} color={colors.primaryInk} />
                <View style={styles.rowText}>
                  <AppText variant="bodyMd" numberOfLines={2}>
                    {item.destination.label}
                  </AppText>
                  <AppText variant="bodySm" color={colors.onSurfaceVariant} numberOfLines={1}>
                    {[context, item.destination.subtitle].filter(Boolean).join(' · ')}
                  </AppText>
                </View>
              </Pressable>
            </View>
          );
        }}
      />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    minHeight: 48,
  },
  input: { flex: 1, fontSize: 16, paddingVertical: 10 },
  list: { paddingBottom: 32, paddingHorizontal: 8 },
  section: { marginTop: 12, marginBottom: 4, marginHorizontal: 8 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingHorizontal: 12,
    paddingVertical: 12,
    minHeight: 56,
    borderRadius: 12,
  },
  rowText: { flex: 1, gap: 2 },
  loadingBlock: { gap: 8, paddingHorizontal: 16, marginBottom: 8 },
  empty: { paddingHorizontal: 20, paddingVertical: 16 },
  failure: { gap: 8, paddingHorizontal: 20, paddingVertical: 12, alignItems: 'flex-start' },
});
