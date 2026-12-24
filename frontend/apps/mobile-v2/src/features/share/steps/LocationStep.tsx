import { useEffect, useRef, useState } from 'react';
import { Keyboard, Linking, Pressable, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { DEFAULT_MAP_CENTER, DEFAULT_PICKER_ZOOM, LOCATED_ZOOM } from '@parkio/geo';
import type { GeocodeResult } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { TextField } from '@/components/ui/TextField';
import { useAnnounceOnIos } from '@/components/ui/announce';
import { MapSurface, type MapSurfaceHandle } from '@/features/map/MapSurface';
import { discoveryFailureCopyKey, discoveryLoadState } from '@/features/map/discoveryQueryState';
import { useLocation, usePlaceSearch } from '@/features/map/hooks';
import { useGoToMyLocation } from '@/features/map/useGoToMyLocation';
import { useT } from '@/i18n/LocaleProvider';
import { placeFullText, placeSecondaryLine } from '@/lib/placeText';
import { useTheme } from '@/theme/ThemeProvider';
import { useShareDraftStore } from '../state/shareDraftStore';

/** GPS accuracy worse than this asks the user to wait / adjust by hand. */
const LOW_ACCURACY_M = 35;
/** The address search shows at most this many suggestions. */
const MAX_SUGGESTIONS = 5;

export interface LocationStepProps {
  /**
   * Scrolls the wizard so that content `y` (relative to this step) is at the top: the address
   * field and its suggestions must stay above the keyboard.
   */
  onRevealAddress?: (y: number) => void;
}

/** One row per distinct place text: the provider can return the same name several times. */
function distinctPlaces(places: GeocodeResult[]): GeocodeResult[] {
  const seen = new Set<string>();
  return places.filter((place) => {
    const key = `${place.primary}|${placeSecondaryLine(place)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * Step 2 — pinpoint + address (brief §12.5.5–6, and the flow gap this app
 * closes): GPS-accuracy gate, center-pin map adjust, free-text address, and a
 * place search whose picks move the pin.
 */
export function LocationStep({ onRevealAddress }: LocationStepProps = {}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const mapRef = useRef<MapSurfaceHandle>(null);
  // Read again on return to the app: a permission granted in Settings then places the pin.
  const device = useLocation({ refreshOnResume: true });
  const { failed: locateFailed, clear: clearLocateFailed, locate } = useGoToMyLocation(device);

  const location = useShareDraftStore((s) => s.location);
  const manualEdited = useShareDraftStore((s) => s.manualLocationEdited);
  const storedPinSource = useShareDraftStore((s) => s.pinSource);
  const addressText = useShareDraftStore((s) => s.addressText);
  const addressPlace = useShareDraftStore((s) => s.addressPlace);
  const gpsAccuracy = useShareDraftStore((s) => s.gpsAccuracy);
  const setLocation = useShareDraftStore((s) => s.setLocation);
  const setAddressText = useShareDraftStore((s) => s.setAddressText);
  const pickAddress = useShareDraftStore((s) => s.pickAddress);

  const [searchQuery, setSearchQuery] = useState('');
  const places = usePlaceSearch(
    searchQuery,
    location ? { lat: location.latitude, lng: location.longitude } : device.position,
  );
  const seededRef = useRef(false);
  // The step asks for the permission by itself once; a denial changes the status and must not ask again.
  const askedRef = useRef(false);
  const seekingRef = useRef(false);
  // What placed the pin, for the card. The server's manual flag stays set once the pin was moved
  // by hand. A draft saved before the source was stored falls back to that flag.
  const pinSource = storedPinSource ?? (manualEdited ? 'manual' : 'gps');
  // The driver has put the pin in its place since the address was last typed.
  const [placedByHand, setPlacedByHand] = useState(pinSource === 'manual');
  const [addressFocused, setAddressFocused] = useState(false);
  const addressYRef = useRef(0);

  // Seed from device GPS when the draft has no location yet.
  useEffect(() => {
    if (seededRef.current) {
      return;
    }
    if (location) {
      seededRef.current = true;
      mapRef.current?.jumpTo({ lat: location.latitude, lng: location.longitude, zoom: LOCATED_ZOOM, silent: true });
      return;
    }
    if (device.status !== 'granted') {
      if (askedRef.current) return;
      askedRef.current = true;
    }
    // The permission just given changes the status while its position is still on the way.
    if (seekingRef.current) return;
    seekingRef.current = true;
    void (async () => {
      const position = await locate({ pressed: false }).finally(() => {
        seekingRef.current = false;
      });
      // The user may have dragged the map or picked an address while the fix was on its way.
      if (seededRef.current || useShareDraftStore.getState().location) {
        return;
      }
      if (position) {
        seededRef.current = true;
        // The accuracy goes with the pin: a later re-read in the background does not move the pin.
        setLocation({ latitude: position.lat, longitude: position.lng }, { accuracy: device.getAccuracy() });
        mapRef.current?.flyTo({ ...position, zoom: LOCATED_ZOOM, silent: true });
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [device.status]);

  const goToMyLocation = async () => {
    const position = await locate({ pressed: true });
    if (position) {
      setLocation(
        { latitude: position.lat, longitude: position.lng },
        { source: 'gps', accuracy: device.getAccuracy() },
      );
      mapRef.current?.flyTo({ ...position, zoom: LOCATED_ZOOM, silent: true });
    }
  };

  const pickPlace = (place: GeocodeResult) => {
    setSearchQuery('');
    seededRef.current = true;
    clearLocateFailed();
    pickAddress(placeFullText(place), { latitude: place.lat, longitude: place.lng });
    Keyboard.dismiss();
    mapRef.current?.flyTo({ lat: place.lat, lng: place.lng, zoom: LOCATED_ZOOM, silent: true });
  };

  const accuracyState = (() => {
    if (!location) {
      const tone = colors.onSurfaceVariant;
      if (device.status === 'denied') {
        return {
          tone,
          icon: 'crosshairs-off' as const,
          label: t('map.permission.blockedTitle'),
          hint: t('share.gps.byHand'),
        };
      }
      if (locateFailed) {
        return {
          tone,
          icon: 'crosshairs-off' as const,
          label: t('share.gps.unavailable'),
          hint: t('share.gps.byHand'),
        };
      }
      return { tone, icon: 'crosshairs-question' as const, label: t('share.gps.searching') };
    }
    if (pinSource === 'gps' && gpsAccuracy !== null && gpsAccuracy > LOW_ACCURACY_M) {
      return {
        tone: colors.tertiary,
        icon: 'crosshairs-gps' as const,
        label: t('share.gps.low', { m: Math.round(gpsAccuracy) }),
        hint: t('share.gps.lowHint'),
      };
    }
    if (pinSource === 'manual') {
      return { tone: colors.primaryInk, icon: 'gesture-tap' as const, label: t('share.location.manualEdited') };
    }
    if (pinSource === 'address') {
      return { tone: colors.primaryInk, icon: 'map-marker-check-outline' as const, label: t('share.location.addressPicked') };
    }
    if (pinSource === 'just-left') {
      return { tone: colors.primaryInk, icon: 'car-outline' as const, label: t('share.location.justLeft') };
    }
    return {
      tone: colors.secondary,
      icon: 'crosshairs-gps' as const,
      label:
        gpsAccuracy === null
          ? t('share.gps.located')
          : t('share.gps.good', { m: Math.round(gpsAccuracy) }),
    };
  })();

  const suggestions =
    places.data && searchQuery.trim().length >= 3
      ? distinctPlaces(places.data).slice(0, MAX_SUGGESTIONS)
      : [];
  const showSuggestions = suggestions.length > 0;

  // Only a picked suggestion moves the pin; other drivers go to the pin, not to the words (AY-17).
  const pinNotice =
    addressText.trim() && !addressPlace && !placedByHand ? t('share.location.pinNotMoved') : null;
  const searchNotice = (() => {
    const state = discoveryLoadState(places);
    if (searchQuery.trim().length < 3 || showSuggestions || state === 'loading') {
      return null;
    }
    return state === 'ready'
      ? t('share.location.addressNotFound')
      : `${t(discoveryFailureCopyKey(state, 'map.search.error'))} ${t('share.gps.byHand')}`;
  })();
  useAnnounceOnIos(pinNotice);
  useAnnounceOnIos(searchNotice);

  // The keyboard covers the lower half of the screen: keep the field and its suggestions above it.
  useEffect(() => {
    if (!addressFocused || !onRevealAddress) {
      return;
    }
    const reveal = () => onRevealAddress(addressYRef.current);
    reveal();
    const subscription = Keyboard.addListener('keyboardDidShow', reveal);
    return () => subscription.remove();
  }, [addressFocused, showSuggestions, onRevealAddress]);

  const mapCenter = location
    ? { lat: location.latitude, lng: location.longitude }
    : (device.position ?? DEFAULT_MAP_CENTER);

  return (
    <View style={styles.container}>
      <AppText variant="titleMd">{t('share.location.title')}</AppText>

      {/* GPS gate */}
      <Card tone={1} padding={12}>
        <View style={styles.gpsRow}>
          <MaterialCommunityIcons name={accuracyState.icon} size={20} color={accuracyState.tone} />
          <View style={styles.gpsLabels}>
            <AppText variant="bodySm" color={accuracyState.tone} accessibilityLiveRegion="polite">
              {accuracyState.label}
            </AppText>
            {'hint' in accuracyState && accuracyState.hint ? (
              <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                {accuracyState.hint}
              </AppText>
            ) : null}
            {location && locateFailed ? (
              <AppText variant="labelSm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
                {t('share.gps.unavailable')}
              </AppText>
            ) : null}
          </View>
        </View>
      </Card>

      {/* Center-pin map */}
      <View style={styles.mapWrap}>
        <MapSurface
          ref={mapRef}
          initialCenter={mapCenter}
          initialZoom={location ? LOCATED_ZOOM : DEFAULT_PICKER_ZOOM}
          interactiveSpots={false}
          onMoveEnd={(event) => {
            if (event.byGesture) {
              seededRef.current = true;
              clearLocateFailed();
              setPlacedByHand(true);
              setLocation({ latitude: event.lat, longitude: event.lng }, { manual: true });
            }
          }}
          style={styles.map}
        />
        {/* Fixed teardrop pin: its tip stands on the centre of the map, the point that is stored. */}
        <View pointerEvents="none" style={styles.pinWrap} testID="share-center-pin">
          <MaterialCommunityIcons
            name="map-marker"
            size={40}
            color={colors.primary}
            testID="share-center-pin-icon"
          />
        </View>
        <View style={styles.mapActions} pointerEvents="box-none">
          <Chip
            icon="crosshairs-gps"
            label={t('share.location.useMyLocation')}
            onPress={() => void goToMyLocation()}
          />
        </View>
      </View>
      <AppText variant="labelSm" color={colors.onSurfaceVariant}>
        {t('share.location.adjustHint')}
      </AppText>

      {/* Address entry + search-driven suggestions */}
      <View
        style={styles.addressBlock}
        onLayout={(event) => {
          addressYRef.current = event.nativeEvent.layout.y;
        }}
      >
        <TextField
          label={t('share.location.address')}
          placeholder={t('share.location.addressPlaceholder')}
          helper={pinNotice ? undefined : t('share.location.addressHelper')}
          value={addressText}
          onChangeText={(value) => {
            setPlacedByHand(false);
            setAddressText(value);
            setSearchQuery(value);
          }}
          onFocus={() => setAddressFocused(true)}
          onBlur={() => setAddressFocused(false)}
          leadingIcon="map-search-outline"
          maxLength={512}
        />
        {pinNotice ? (
          <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
            {pinNotice}
          </AppText>
        ) : null}
        {searchNotice ? (
          <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
            {searchNotice}
          </AppText>
        ) : null}
        {showSuggestions ? (
          <Card tone={1} padding={6}>
            {suggestions.map((place) => (
              <Pressable
                key={place.id}
                onPress={() => pickPlace(place)}
                accessibilityRole="button"
                accessibilityLabel={placeFullText(place)}
                style={({ pressed }) => [styles.placeRow, pressed && { opacity: 0.6 }]}
              >
                <MaterialCommunityIcons name="map-marker-outline" size={17} color={colors.onSurfaceVariant} />
                <View style={styles.placeLabels}>
                  <AppText variant="bodySm" numberOfLines={1}>
                    {place.primary}
                  </AppText>
                  {placeSecondaryLine(place) ? (
                    <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
                      {placeSecondaryLine(place)}
                    </AppText>
                  ) : null}
                </View>
                <MaterialCommunityIcons name="arrow-top-left" size={15} color={colors.outline} />
              </Pressable>
            ))}
          </Card>
        ) : null}
      </View>

      {device.status === 'denied' && !location ? (
        <Button
          // Named by what a press does: the system dialog while it can still be shown, else Settings.
          // Not "Devam": the page's own button under it says that.
          label={device.canAskAgain ? t('share.location.askPermission') : t('map.permission.openSettings')}
          variant="tonal"
          size="md"
          // A permanent denial answers the request at once, with no dialog: only Settings can grant it.
          onPress={() => void (device.getCanAskAgain() ? device.request() : Linking.openSettings())}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  addressBlock: { gap: 10 },
  gpsRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  gpsLabels: { flex: 1, gap: 1 },
  mapWrap: { height: 260, borderRadius: 20, overflow: 'hidden' },
  map: { flex: 1 },
  pinWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    // The tip is at 22/24 of the 40 dp icon, 16.7 dp under its middle (MM-4).
    bottom: 33,
    alignItems: 'center',
    justifyContent: 'center',
  },
  mapActions: { position: 'absolute', bottom: 10, left: 10 },
  placeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 8,
    paddingVertical: 8,
  },
  placeLabels: { flex: 1 },
});
