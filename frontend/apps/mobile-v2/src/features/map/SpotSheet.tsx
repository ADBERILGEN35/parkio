import { useCallback, useMemo, useState } from 'react';
import { Image, StyleSheet, View, useWindowDimensions } from 'react-native';
import BottomSheet, { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import type { PublicSpot } from '@parkio/types';
import { PAGE_MAX_WIDTH } from '@/components/layout/pageColumn';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { CountdownText } from '@/components/spots/CountdownText';
import { SpotPhoto } from '@/components/spots/SpotPhoto';
import { FreshnessRing, useNowTick } from '@/components/spots/FreshnessRing';
import { isOpenSpot, spotAt, spotCommunityWarning, statusVisual } from '@/components/spots/statusVisuals';
import { spotChips, spotTitle } from '@/components/spots/spotChips';
import { SpotActions } from '@/features/spots/SpotActions';
import { SpotDirectionsButton, canDriveTo } from '@/features/spots/SpotDirectionsButton';
import { useOwnSpot } from '@/features/spots/useOwnSpot';
import { useSavedVehicleType } from '@/features/spots/useSavedVehicleType';
import { useSpotPhoto } from '@/features/spots/useSpotPhoto';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { formatDistance, formatSharedAgo, remainingFraction, remainingMs } from '@/lib/time';
import { radius as radiusTokens, shadows } from '@/theme/tokens';
import { serverTimeAt } from '@/services/serverClock';
import { useTheme } from '@/theme/ThemeProvider';
import { useCloseOnBack } from './useCloseOnBack';

export interface SpotSheetProps {
  spot: PublicSpot | null;
  distanceMeters: number | null;
  onClose: () => void;
  /** This driver's claim succeeded, perhaps after the spot had left the map. Without it: `onClose`. */
  onClaimed?: () => void;
  onOpenDetail: (spotId: string) => void;
  /** Android Back closes the sheet; false while the map screen is not on screen. */
  closeOnBack?: boolean;
}

const PEEK_HEIGHT = 176;
/** The directions button and the gap above it. */
const DIRECTIONS_LINE = 56;
/** Two title lines and the status line; larger system text makes them, not the buttons, higher. */
const PEEK_TEXT_HEIGHT = 62;

/**
 * The map spot bottom sheet (pen `VrgtM` peek / `xHdwd` expanded): peek shows
 * the evidence essentials, two actions and the way there; dragging up reveals the
 * full photo, chips, description and the detail link.
 */
export function SpotSheet(props: SpotSheetProps) {
  // The 1 s countdown clock runs only while a spot is shown, not for the mounted, hidden map.
  if (!props.spot) {
    return null;
  }
  return <OpenSpotSheet {...props} spot={props.spot} />;
}

function OpenSpotSheet({
  spot: openedSpot,
  distanceMeters,
  onClose,
  onClaimed = onClose,
  onOpenDetail,
  closeOnBack = true,
}: SpotSheetProps & { spot: PublicSpot }) {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const now = serverTimeAt(useNowTick(1000));
  const spot = spotAt(openedSpot, now);
  // The spot whose sheet is dragged up: a collapse or another spot goes back to the small copy.
  const [expandedSpotId, setExpandedSpotId] = useState<string | null>(null);
  const expanded = expandedSpotId === spot.id;
  // The small copy fits the peek thumbnail; the expanded photo asks for the original once the sheet
  // is dragged up, and shows the small one until it has loaded.
  const photo = useSpotPhoto(spot.id, { variant: 'small' });
  const fullPhoto = useSpotPhoto(spot.id, { enabled: expanded });
  const { colors } = theme;
  // The small peek image shows only an icon when it fails; the large one below says so and retries.
  const [thumbFailedUri, setThumbFailedUri] = useState<string | null>(null);
  const thumbFailed = photo.isError || (photo.data != null && thumbFailedUri === photo.data);

  const { ownership } = useOwnSpot(spot.id, spot.viewerOwnsSpot);
  const directions = canDriveTo(spot, ownership);
  const savedVehicle = useSavedVehicleType(directions);
  const { fontScale } = useWindowDimensions();
  const peekHeight =
    PEEK_HEIGHT +
    (directions ? DIRECTIONS_LINE : 0) +
    Math.round(PEEK_TEXT_HEIGHT * Math.max(0, fontScale - 1));
  const snapPoints = useMemo(() => [peekHeight, '62%'], [peekHeight]);
  // The owner mounts a new sheet for each opening (it starts at the peek); a refreshed spot keeps
  // the position the user dragged it to.
  useCloseOnBack(closeOnBack, onClose);

  const handleChange = useCallback(
    (index: number) => {
      if (index === -1) {
        onClose();
        return;
      }
      setExpandedSpotId(index > 0 ? openedSpot.id : null);
    },
    [onClose, openedSpot.id],
  );

  const live = isOpenSpot(spot);
  const fraction =
    live && spot.expiresAt ? remainingFraction(spot.createdAt, spot.expiresAt, now) : 0;
  const remaining = live && spot.expiresAt ? remainingMs(spot.expiresAt, now) : 0;
  const visual = statusVisual(spot.status, theme);
  const chips = spotChips(spot, t, { vehicle: savedVehicle });
  const warning = spotCommunityWarning(spot);

  return (
    <BottomSheet
      style={styles.sheet}
      snapPoints={snapPoints}
      enablePanDownToClose
      onChange={handleChange}
      backgroundStyle={[{ backgroundColor: colors.surface, borderRadius: radiusTokens.sheet }, shadows.ambientDeep]}
      handleIndicatorStyle={{ backgroundColor: colors.outlineVariant, width: 36 }}
    >
      <BottomSheetScrollView contentContainerStyle={styles.content}>
        {/* Peek block */}
        <View style={styles.peekRow}>
          <View style={[styles.thumbWrap, { backgroundColor: colors.surfaceContainer2 }]}>
            {photo.data && !thumbFailed ? (
              <Image
                source={{ uri: photo.data }}
                style={styles.thumb}
                resizeMode="cover"
                onError={() => setThumbFailedUri(photo.data ?? null)}
              />
            ) : (
              <MaterialCommunityIcons
                name={thumbFailed ? 'image-broken-variant' : 'image-outline'}
                size={22}
                color={colors.outline}
              />
            )}
          </View>
          <View style={styles.peekLabels}>
            <AppText variant="titleMd" numberOfLines={2}>
              {spotTitle(spot, t)}
            </AppText>
            <View style={styles.metaRow}>
              <MaterialCommunityIcons name={visual.icon} size={13} color={visual.fg} />
              <AppText
                variant="bodySm"
                color={warning ? visual.fg : colors.onSurfaceVariant}
                numberOfLines={1}
                style={styles.metaText}
              >
                {/* One report keeps the spot listed; the peek names the doubt, not "suspicious". */}
                {warning ? t(`spot.warningShort.${warning}`) : t(`status.${spot.status}`)}
                {typeof distanceMeters === 'number' ? ` · ${formatDistance(distanceMeters, locale)}` : ''}
              </AppText>
            </View>
          </View>
          {live && (
            <View style={styles.ringWrap}>
              <FreshnessRing fraction={fraction} size={48} strokeWidth={3}>
                <MaterialCommunityIcons name="clock-outline" size={16} color={colors.onSurfaceVariant} />
              </FreshnessRing>
              <CountdownText remainingMs={remaining} fraction={fraction} variant="labelSm" />
            </View>
          )}
        </View>

        {!live ? null : (
          <SpotActions
            spotId={spot.id}
            position={{ latitude: spot.latitude, longitude: spot.longitude }}
            variant="peek"
            viewerOwnsSpot={spot.viewerOwnsSpot}
            communityWarning={spot.communityWarning}
            // Closed by the driver's own claim, not by the next answer, which no longer lists it.
            onClaimed={onClaimed}
          />
        )}
        {directions ? <SpotDirectionsButton spot={spot} /> : null}

        {/* Expanded content */}
        <View style={styles.expanded}>
          {warning ? (
            <View style={styles.warningRow} testID="spot-sheet-warning">
              <MaterialCommunityIcons name="alert-outline" size={16} color={visual.fg} />
              <AppText variant="bodySm" color={visual.fg} style={styles.metaText}>
                {t(`spot.warning.${warning}`)}
              </AppText>
            </View>
          ) : null}
          <SpotPhoto
            uri={fullPhoto.data ?? photo.data}
            linkFailed={photo.isError && (!expanded || fullPhoto.isError)}
            onRetry={() => {
              setThumbFailedUri(null);
              void photo.refetch();
              if (expanded) void fullPhoto.refetch();
            }}
            iconSize={30}
            style={[styles.photoCard, { backgroundColor: colors.surfaceContainer2 }]}
          />
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {formatSharedAgo(spot.createdAt, now, locale, t)}
          </AppText>
          {spot.description ? <AppText variant="bodyMd">{spot.description}</AppText> : null}
          <View style={styles.chips}>
            {chips.map((chip) => (
              <Chip
                key={chip.key}
                icon={chip.icon}
                label={chip.label}
                accessibilityLabel={chip.accessibilityLabel}
                selected={chip.selected}
                size="sm"
                numberOfLines={2}
              />
            ))}
          </View>
          <Button
            label={t('spot.communitySignal')}
            variant="ghost"
            size="md"
            icon="chevron-right"
            onPress={() => onOpenDetail(spot.id)}
          />
        </View>
      </BottomSheetScrollView>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  sheet: { maxWidth: PAGE_MAX_WIDTH },
  content: { paddingHorizontal: 16, paddingBottom: 28, gap: 12 },
  peekRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  thumbWrap: {
    width: 56,
    height: 56,
    borderRadius: 14,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumb: { width: 56, height: 56 },
  peekLabels: { flex: 1, gap: 3 },
  metaRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  metaText: { flexShrink: 1 },
  warningRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  ringWrap: { alignItems: 'center', gap: 2 },
  // Enough top padding that the photo card stays below the fold at peek height.
  expanded: { gap: 10, paddingTop: 16 },
  photoCard: { height: 170, borderRadius: 16, overflow: 'hidden' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
});
