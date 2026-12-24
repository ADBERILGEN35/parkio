import { useContext, useRef, useState } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { DEFAULT_MAP_CENTER } from '@parkio/geo';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Glass } from '@/components/ui/Glass';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spoken, SpokenText } from '@/components/ui/Spoken';
import { PageInFront, sentences } from '@/components/ui/announce';
import type { LocationState } from '@/features/map/hooks';
import { useT, type Translator } from '@/i18n/LocaleProvider';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';
import { ParkHerePinPicker, type MapView, type MarkedPlace } from './ParkHerePinPicker';
import { useLastKnownParkedCar } from './parkedCarCopy';
import { useActiveParkingSession } from './useActiveParkingSession';
import { useParkHereAtTarget } from './useParkHereAtTarget';
import {
  useStartParkingSession,
  type StartParkingPhase,
  type StartParkingSessionControls,
} from './useStartParkingSession';

/** The phone cannot say where the car is, but the driver can (D-P18). */
const DRIVER_CAN_MARK: ReadonlySet<StartParkingPhase> = new Set<StartParkingPhase>([
  'permissionDeniedAsk',
  'permissionDeniedSettings',
  'preciseLocationOff',
  'locationFailed',
  'locationTimeout',
  'locationInaccurate',
]);

/**
 * Map chrome strip for manual “Park ettim” (S1-P0-03).
 * Hidden while an ACTIVE session is known; reuses Glass/Button density from Smart Return.
 */
export function ParkHereStartControl({
  location,
  mapView = DEFAULT_MAP_CENTER,
}: {
  location: LocationState;
  mapView?: MapView;
}) {
  const t = useT();
  const toast = useToast();
  const active = useActiveParkingSession();
  const lastKnown = useLastKnownParkedCar(active);
  const startControls = useStartParkingSession(location);
  const marked = useParkHereAtTarget();
  const inFront = useContext(PageInFront);
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerOpenRef = useRef(false);
  const [markError, setMarkError] = useState<MarkError | null>(null);
  const showPicker = (open: boolean) => {
    pickerOpenRef.current = open;
    setPickerOpen(open);
  };

  // Each try fails for a reason of its own: what the last save said is over.
  const start = async () => {
    setMarkError(null);
    await startControls.start();
  };

  const retry = async () => {
    setMarkError(null);
    await startControls.retry();
  };

  const saveMarkedPlace = async ({ lat, lng, name }: MarkedPlace) => {
    setMarkError(null);
    const { status } = await marked.start({
      latitude: lat,
      longitude: lng,
      placeName: name,
      originSurface: 'map_location',
    });
    if (status === 'busy') return;
    if (status === 'offline' || status === 'error') {
      // Said in the picker, or on the card when the picker was closed meanwhile.
      setMarkError({
        text: t(
          status === 'offline' ? 'parkingSession.start.offlineBody' : 'parkedCar.parkHere.failed',
        ),
        heard: pickerOpenRef.current,
      });
      return;
    }
    showPicker(false);
    startControls.reset();
    if (status === 'success') toast.show(t('parkedCar.parkHere.success'), 'success');
    else toast.show(t('parkedCar.parkHere.alreadyActive'), 'neutral');
  };

  // Do not compete with a restored/created ACTIVE session. Wait for active restore before offering
  // start (avoids flash + false dual CTA). A restore paused offline would hide the control, and its
  // offline message, until the connection returns; not when the phone knows of a running record.
  const hidden =
    Boolean(active.data) ||
    lastKnown !== null ||
    (active.isPending && active.fetchStatus !== 'paused');

  return (
    <>
      {hidden ? null : (
        <PageInFront.Provider value={inFront && !pickerOpen}>
          <StartCard
            controls={{ ...startControls, start, retry }}
            marking={marked.busy}
            markError={markError}
            onMark={() => {
              setMarkError(null);
              showPicker(true);
            }}
          />
        </PageInFront.Provider>
      )}
      <ParkHerePinPicker
        visible={pickerOpen}
        rough={startControls.roughPlace}
        mapView={mapView}
        saving={marked.busy}
        error={markError?.text ?? null}
        onSave={(place) => void saveMarkedPlace(place)}
        onClose={() => showPicker(false)}
      />
    </>
  );
}

interface MarkError {
  text: string;
  /** The picker was open and has said it. */
  heard: boolean;
}

function StartCard({
  controls,
  marking,
  markError,
  onMark,
}: {
  controls: StartParkingSessionControls;
  /** The place marked on the map is on its way to the server. */
  marking: boolean;
  markError: MarkError | null;
  onMark: () => void;
}) {
  const theme = useTheme();
  const t = useT();
  const { colors } = theme;
  const { busy, start, retry, reset } = controls;
  const phase = marking ? 'submitting' : controls.phase;

  if (phase === 'idle') {
    return (
      <Glass radius={16}>
        <View style={styles.row} testID="park-here-start">
          <View style={[styles.iconBubble, { backgroundColor: colors.primaryFixed }]}>
            <MaterialCommunityIcons name="car-outline" size={18} color={colors.primaryInk} />
          </View>
          <View style={styles.labels}>
            <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
              {t('parkingSession.start.title')}
            </AppText>
            <AppText variant="labelSm" color={colors.onSurfaceVariant} numberOfLines={1}>
              {t('parkingSession.start.lead')}
            </AppText>
          </View>
          <Button
            label={t('parkingSession.start.cta')}
            size="sm"
            loading={busy}
            disabled={busy}
            onPress={() => void start()}
            accessibilityHint={t('parkingSession.start.a11y')}
          />
        </View>
      </Glass>
    );
  }

  if (isBusyPhase(phase)) {
    return (
      <Glass radius={16}>
        <View
          style={styles.row}
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={busyLabel(phase, t)}
          testID="park-here-busy"
        >
          <Skeleton width={34} height={34} radius={17} />
          <View style={styles.labels}>
            <SpokenText variant="bodySm" numberOfLines={1} style={styles.title}>
              {busyLabel(phase, t)}
            </SpokenText>
            <Skeleton height={12} radius={4} style={styles.leadSkeleton} />
          </View>
        </View>
      </Glass>
    );
  }

  const failure = failureCopy(phase, t);
  if (!failure) {
    return null;
  }
  const reason = markError?.text ?? failure.body;

  return (
    <Glass radius={16}>
      <View style={styles.row} testID="park-here-error">
        <View style={[styles.iconBubble, { backgroundColor: colors.surfaceContainer2 }]}>
          <MaterialCommunityIcons name={failure.icon} size={18} color={colors.tertiary} />
        </View>
        <Spoken
          message={sentences(failure.title, reason)}
          spoken={!markError?.heard}
          style={styles.labels}
        >
          <AppText variant="bodySm" numberOfLines={1} style={styles.title}>
            {failure.title}
          </AppText>
          <AppText variant="labelSm" color={colors.onSurfaceVariant}>
            {reason}
          </AppText>
        </Spoken>
        {phase === 'permissionDeniedSettings' ? (
          <Button
            label={t('map.permission.openSettings')}
            size="sm"
            variant="tonal"
            onPress={() => void Linking.openSettings()}
          />
        ) : phase === 'preciseLocationOff' ? (
          <Button
            label={t('map.permission.openSettings')}
            size="sm"
            variant="tonal"
            onPress={() => {
              void Linking.openSettings();
              // Precise location is switched on in Settings; offer the start again for the return.
              reset();
            }}
          />
        ) : phase === 'permissionDeniedAsk' ? (
          <Button
            label={t('common.next')}
            size="sm"
            variant="tonal"
            loading={busy}
            onPress={() => void retry()}
          />
        ) : (
          <Button
            label={t('common.retry')}
            size="sm"
            variant="tonal"
            loading={busy}
            onPress={() => void retry()}
          />
        )}
      </View>
      {DRIVER_CAN_MARK.has(phase) ? (
        <Button
          label={t('parkingSession.start.markOnMap')}
          icon="map-marker-outline"
          size="sm"
          variant="ghost"
          block
          wrapLabel
          onPress={onMark}
          style={styles.mark}
        />
      ) : null}
    </Glass>
  );
}

function isBusyPhase(phase: StartParkingPhase): boolean {
  return (
    phase === 'requestingPermission' ||
    phase === 'acquiringLocation' ||
    phase === 'submitting' ||
    phase === 'reconciling'
  );
}

function busyLabel(phase: StartParkingPhase, t: Translator): string {
  switch (phase) {
    case 'requestingPermission':
      return t('parkingSession.start.requestingPermission');
    case 'acquiringLocation':
      return t('parkingSession.start.acquiringLocation');
    case 'submitting':
      return t('parkingSession.start.submitting');
    case 'reconciling':
      return t('parkingSession.start.reconciling');
    default:
      return t('parkingSession.start.submitting');
  }
}

function failureCopy(
  phase: StartParkingPhase,
  t: Translator,
): { title: string; body: string; icon: keyof typeof MaterialCommunityIcons.glyphMap } | null {
  switch (phase) {
    case 'permissionDeniedAsk':
      return {
        title: t('parkingSession.start.permissionTitle'),
        body: t('parkingSession.start.permissionAskBody'),
        icon: 'map-marker-off-outline',
      };
    case 'permissionDeniedSettings':
      return {
        title: t('parkingSession.start.permissionTitle'),
        body: t('parkingSession.start.permissionSettingsBody'),
        icon: 'map-marker-off-outline',
      };
    case 'locationFailed':
      return {
        title: t('parkingSession.start.locationFailedTitle'),
        body: t('parkingSession.start.locationFailedBody'),
        icon: 'crosshairs-gps',
      };
    case 'preciseLocationOff':
      return {
        title: t('parkingSession.start.preciseOffTitle'),
        body: t('parkingSession.start.preciseOffBody'),
        icon: 'map-marker-radius-outline',
      };
    case 'locationTimeout':
      return {
        title: t('parkingSession.start.locationTimeoutTitle'),
        body: t('parkingSession.start.locationTimeoutBody'),
        icon: 'timer-sand',
      };
    case 'locationInaccurate':
      return {
        title: t('parkingSession.start.locationInaccurateTitle'),
        body: t('parkingSession.start.locationInaccurateBody'),
        icon: 'crosshairs-question',
      };
    case 'offline':
      return {
        title: t('parkingSession.start.offlineTitle'),
        body: t('parkingSession.start.offlineBody'),
        icon: 'wifi-off',
      };
    case 'ambiguous':
      return {
        title: t('parkingSession.start.ambiguousTitle'),
        body: t('parkingSession.start.ambiguousBody'),
        icon: 'cloud-off-outline',
      };
    case 'reconcileFailed':
      return {
        title: t('parkingSession.start.reconcileFailedTitle'),
        body: t('parkingSession.start.reconcileFailedBody'),
        icon: 'car-off',
      };
    case 'rejected':
      return {
        title: t('parkingSession.start.rejectedTitle'),
        body: t('parkingSession.start.rejectedBody'),
        icon: 'alert-circle-outline',
      };
    default:
      return null;
  }
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  iconBubble: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labels: { flex: 1, gap: 1 },
  title: { fontFamily: 'Inter_600SemiBold' },
  leadSkeleton: { marginTop: 4, width: '70%' },
  mark: { marginHorizontal: 12, marginBottom: 8 },
});