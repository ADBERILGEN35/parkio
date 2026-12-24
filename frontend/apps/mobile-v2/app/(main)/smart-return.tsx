import { useEffect, useRef, useState } from 'react';
import { Modal, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { DEFAULT_MAP_CENTER, DEFAULT_PICKER_ZOOM, LOCATED_ZOOM, type LatLng } from '@parkio/geo';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { Spoken, SpokenText } from '@/components/ui/Spoken';
import { TextField } from '@/components/ui/TextField';
import { Toggle } from '@/components/ui/Toggle';
import { sentences, useAnnounceOnIos } from '@/components/ui/announce';
import { MapSurface, type MapSurfaceHandle } from '@/features/map/MapSurface';
import { useLocation } from '@/features/map/hooks';
import { useGoToMyLocation } from '@/features/map/useGoToMyLocation';
import { SmartReturnDistanceCard } from '@/features/smart-return/SmartReturnDistanceCard';
import { SmartReturnTodayCard } from '@/features/smart-return/SmartReturnTodayCard';
import { useSmartReturn, useSmartReturnMutations } from '@/features/smart-return/useSmartReturn';
import { appConfig } from '@/config/env';
import { SessionEndedError } from '@/data/useSessionMutation';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { parseTimeOfDay } from '@/lib/time';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

const LEAD_OPTIONS = [5, 10, 15, 30, 45, 60, 90, 120];

/** Smart Return settings + today card (brief §12.8) — privacy-first, opt-in. */
export default function SmartReturnScreen() {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const insets = useSafeAreaInsets();
  const { colors } = theme;

  const settings = useSmartReturn();
  const mutations = useSmartReturnMutations();
  // Uncommitted-edit pattern: null = "not touched", display falls back to the
  // server value — no hydration effect needed.
  const [homeLabelEdit, setHomeLabelEdit] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  // Only the switch turns the feature on; choosing a home by itself does not (MB-16).
  const [enableWithHome, setEnableWithHome] = useState(false);
  const [deleteHomeOpen, setDeleteHomeOpen] = useState(false);
  const [returnMinutesEdit, setReturnMinutesEdit] = useState<number | null>(null);

  const serverReturnMinutes = (() => {
    const parsed = settings.data?.defaultReturnTime
      ? parseTimeOfDay(settings.data.defaultReturnTime)
      : null;
    return parsed ? parsed.hours * 60 + parsed.minutes : 18 * 60;
  })();
  const homeLabel = homeLabelEdit ?? settings.data?.homeLabel ?? '';
  const returnMinutes = returnMinutesEdit ?? serverReturnMinutes;

  if (!appConfig.features.smartReturn) {
    return (
      <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
        <ScreenHeader title={t('smartReturn.title')} />
        <EmptyState title={t('smartReturn.unavailable')} body={t('smartReturn.masterHint')} />
      </SafeAreaView>
    );
  }

  const data = settings.data;
  const settingsState = queryScreenState(settings);
  const hh = Math.floor(returnMinutes / 60) % 24;
  const mm = returnMinutes % 60;
  const timeLabel = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;

  const save = (body: Parameters<typeof mutations.updateSettings.mutate>[0], quiet = false) => {
    mutations.updateSettings.mutate(body, {
      onSuccess: () => {
        if (!quiet) {
          toast.show(t('smartReturn.saved'), 'success');
        }
      },
      onError: () => toast.show(t('common.error.generic'), 'error'),
    });
  };

  const openPicker = (enable: boolean) => {
    setEnableWithHome(enable);
    setPickerOpen(true);
  };

  const saveHome = async (center: LatLng) => {
    await mutations.updateSettings.mutateAsync({
      homeLatitude: center.lat,
      homeLongitude: center.lng,
      // The server leaves the label unchanged for null; an empty label clears it.
      homeLabel: homeLabel.trim(),
      ...(enableWithHome ? { enabled: true } : {}),
    });
    // Show what the server stored from now on.
    setHomeLabelEdit(null);
    toast.show(t('smartReturn.saved'), 'success');
  };

  const toggleEnabled = (enabled: boolean) => {
    if (enabled && data?.homeLatitude == null) {
      toast.show(t('smartReturn.needsHome'));
      openPicker(true);
      return;
    }
    save({ enabled }, true);
  };

  // Turning the feature off keeps the home; only this asks the server to forget it.
  const deleteHome = () => {
    mutations.updateSettings.mutate(
      { enabled: false, clearHome: true },
      {
        onSuccess: (stored) => {
          setDeleteHomeOpen(false);
          setHomeLabelEdit(null);
          // A server without clearHome turns the feature off and keeps the home.
          if (stored.homeLatitude != null || stored.homeLongitude != null) {
            toast.show(t('smartReturn.deleteHome.notDeleted'), 'error');
          } else {
            toast.show(t('smartReturn.deleteHome.done'), 'success');
          }
        },
        onError: () => {
          setDeleteHomeOpen(false);
          toast.show(t('common.error.generic'), 'error');
        },
      },
    );
  };

  const stepTime = (delta: number) => {
    setReturnMinutesEdit(Math.min(23 * 60 + 45, Math.max(0, returnMinutes + delta)));
  };

  const saveTime = () => {
    save({ defaultReturnTime: `${timeLabel}:00` });
  };

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader
        title={t('smartReturn.title')}
        // The stores refuse an app that calls itself a beta.
        trailing={appConfig.appEnv !== 'production' ? <Chip label={t('smartReturn.beta')} size="sm" /> : undefined}
      />
      {settingsState === 'offline' || settingsState === 'error' ? (
        <QueryFailureState
          state={settingsState}
          error={settings.error}
          title={t('smartReturn.loadError')}
          onRetry={() => void settings.refetch()}
        />
      ) : settingsState === 'loading' || !data ? (
        <View style={styles.loading}>
          <Skeleton height={72} radius={16} />
          <Skeleton height={140} radius={16} />
        </View>
      ) : (
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 32 }]}
          showsVerticalScrollIndicator={false}
        >
          {/* Master toggle */}
          <Card style={styles.rowCard}>
            <View style={styles.rowBetween}>
              <View style={styles.rowLabels}>
                <AppText variant="titleMd">{t('smartReturn.master')}</AppText>
                <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                  {t('smartReturn.masterHint')}
                </AppText>
              </View>
              <Toggle
                value={data.enabled}
                onValueChange={toggleEnabled}
                accessibilityLabel={t('smartReturn.master')}
              />
            </View>
          </Card>

          {/* Today: plan, change, "not by car" or cancel (#682). The SMART_RETURN_PROMPT push opens here. */}
          {data.enabled && data.homeLatitude != null ? <SmartReturnTodayCard settings={data} /> : null}

          {/* Home location */}
          <Card style={styles.sectionCard}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('smartReturn.home')}
            </AppText>
            <View style={styles.rowBetween}>
              <View style={styles.homeStatus}>
                <MaterialCommunityIcons
                  name={data.homeLatitude != null ? 'home-map-marker' : 'home-alert-outline'}
                  size={20}
                  color={data.homeLatitude != null ? colors.secondary : colors.tertiary}
                />
                <AppText variant="bodyMd">
                  {data.homeLatitude != null ? (data.homeLabel ?? t('smartReturn.homeSet')) : t('smartReturn.homeUnset')}
                </AppText>
              </View>
              <Button
                label={t('smartReturn.setHome')}
                variant="tonal"
                size="sm"
                block={false}
                onPress={() => openPicker(false)}
              />
            </View>
            {data.homeLatitude != null ? (
              <Button
                label={t('smartReturn.deleteHome')}
                variant="ghost"
                size="sm"
                block={false}
                icon="delete-outline"
                onPress={() => setDeleteHomeOpen(true)}
              />
            ) : null}
          </Card>

          {/* Default return time */}
          <Card style={styles.sectionCard}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('smartReturn.returnTime')}
            </AppText>
            <View style={styles.timeRow}>
              <IconButton icon="minus" size={38} variant="surface" elevated accessibilityLabel={t('smartReturn.stepEarlier', { minutes: 15 })} onPress={() => stepTime(-15)} />
              <SpokenText variant="countdownLg" tabular onlyChanges>
                {timeLabel}
              </SpokenText>
              <IconButton icon="plus" size={38} variant="surface" elevated accessibilityLabel={t('smartReturn.stepLater', { minutes: 15 })} onPress={() => stepTime(15)} />
              <Button label={t('common.save')} size="sm" block={false} onPress={saveTime} />
            </View>
          </Card>

          {/* Reminder lead */}
          <Card style={styles.sectionCard}>
            <AppText variant="labelMd" uppercase color={colors.onSurfaceVariant}>
              {t('smartReturn.lead')}
            </AppText>
            <View style={styles.leadRow}>
              {LEAD_OPTIONS.map((minutes) => (
                <Chip
                  key={minutes}
                  label={t('smartReturn.leadValue', { m: minutes })}
                  size="sm"
                  selected={data.reminderLeadMinutes === minutes}
                  onPress={() => save({ reminderLeadMinutes: minutes }, true)}
                />
              ))}
            </View>
          </Card>

          {/* How far around home Smart Return looks (D-H1: the stored preferred radius). */}
          <SmartReturnDistanceCard />

          {/* Privacy — in context, plain language. */}
          <Card tone={1} shadow={false} style={styles.privacyCard}>
            <MaterialCommunityIcons name="shield-check-outline" size={20} color={colors.primaryInk} />
            <AppText variant="bodySm" color={colors.onSurfaceVariant} style={styles.privacyText}>
              {t('smartReturn.privacy')}
            </AppText>
          </Card>
        </ScrollView>
      )}

      <ConfirmModal
        visible={deleteHomeOpen}
        title={t('smartReturn.deleteHome.title')}
        body={t('smartReturn.deleteHome.body')}
        confirmLabel={t('common.delete')}
        cancelLabel={t('common.cancel')}
        confirmVariant="destructive"
        loading={mutations.updateSettings.isPending}
        onConfirm={deleteHome}
        onCancel={() => setDeleteHomeOpen(false)}
      />

      <HomePickerModal
        visible={pickerOpen}
        initial={
          data?.homeLatitude != null && data.homeLongitude != null
            ? { lat: data.homeLatitude, lng: data.homeLongitude }
            : null
        }
        label={homeLabel}
        onChangeLabel={setHomeLabelEdit}
        onClose={() => setPickerOpen(false)}
        onSave={saveHome}
      />
    </SafeAreaView>
  );
}

interface HomePickerProps {
  visible: boolean;
  initial: LatLng | null;
  label: string;
  onChangeLabel: (value: string) => void;
  onClose: () => void;
  /** Resolves once the server has the home. */
  onSave: (center: LatLng) => Promise<void>;
}

function HomePickerModal({ visible, onClose, ...picker }: HomePickerProps) {
  const device = useLocation();
  return (
    <Modal
      visible={visible}
      animationType="slide"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      {/* Mounted with each opening, so nothing of a cancelled choice is left (S-D8). */}
      <HomePicker device={device} onClose={onClose} {...picker} />
    </Modal>
  );
}

function HomePicker({
  device,
  initial,
  label,
  onChangeLabel,
  onClose,
  onSave,
}: Omit<HomePickerProps, 'visible'> & { device: ReturnType<typeof useLocation> }) {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const mapRef = useRef<MapSurfaceHandle>(null);
  // The map reads its first centre once. What is saved is always what it shows: a position that
  // arrives later moves neither.
  const [start] = useState<LatLng>(initial ?? device.position ?? DEFAULT_MAP_CENTER);
  const [center, setCenter] = useState<LatLng>(start);
  // With no home and no position the map shows the middle of the city, which is nobody's home.
  const [chosen, setChosen] = useState(initial !== null || device.position !== null);
  const {
    failed: locateFailed,
    searching: locating,
    clear: clearLocateFailed,
    locate,
  } = useGoToMyLocation(device);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const openRef = useRef(true);
  useEffect(() => {
    openRef.current = true;
    return () => {
      openRef.current = false;
    };
  }, []);
  useAnnounceOnIos(saveError);
  const { colors } = theme;

  const save = async () => {
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave(center);
      // A save that ends after "Geri" must not close the picker that was opened since.
      if (openRef.current) onClose();
    } catch (error) {
      // Somebody else may be signed in by now: this is not theirs to hear.
      if (error instanceof SessionEndedError) return;
      const { message } = describeApiError(error, t);
      if (openRef.current) {
        setSaveError(message);
        setSaving(false);
      } else {
        toast.show(message, 'error');
      }
    } finally {
      savingRef.current = false;
    }
  };

  return (
    <SafeAreaView style={[styles.pickerSafe, { backgroundColor: colors.background }]}>
      <ScreenHeader title={t('smartReturn.setHome')} onBack={onClose} />
      {/* A modal window is not resized for the keyboard: the map gives way instead. */}
      <KeyboardSpace ios testID="home-picker-keyboard">
        <View style={styles.pickerMapWrap}>
          <MapSurface
            ref={mapRef}
            // Read again by a map that has to restart (dark mode, a renderer the system ended).
            initialCenter={center}
            initialZoom={initial ? LOCATED_ZOOM : DEFAULT_PICKER_ZOOM}
            interactiveSpots={false}
            onMoveEnd={(event) => {
              // Not for the move that a resized map reports, by this text or the keyboard.
              if (event.byGesture) {
                clearLocateFailed();
                setChosen(true);
              }
              setCenter({ lat: event.lat, lng: event.lng });
            }}
            style={styles.pickerMap}
          />
          <View pointerEvents="none" style={styles.pickerPin}>
            <MaterialCommunityIcons name="home-map-marker" size={42} color={colors.primary} />
          </View>
          <View style={styles.pickerLocate}>
            <IconButton
              icon="crosshairs-gps"
              size={44}
              variant="surface"
              elevated
              busy={locating}
              accessibilityLabel={t('share.location.useMyLocation')}
              onPress={() => {
                void locate({ pressed: true }).then((position) => {
                  if (position) {
                    mapRef.current?.flyTo({ ...position, zoom: LOCATED_ZOOM });
                    setCenter(position);
                    setChosen(true);
                  }
                });
              }}
            />
          </View>
        </View>
        <View style={styles.pickerFooter}>
          <AppText variant="bodySm" color={colors.onSurfaceVariant}>
            {t('smartReturn.homeHint')}
          </AppText>
          {locateFailed ? (
            // A toast would stay behind this modal window.
            <Spoken message={sentences(t('share.gps.unavailable'), t('share.gps.byHand'))}>
              <AppText variant="bodySm" color={colors.onSurfaceVariant}>
                {t('share.gps.unavailable')}
              </AppText>
              <AppText variant="labelSm" color={colors.onSurfaceVariant}>
                {t('share.gps.byHand')}
              </AppText>
            </Spoken>
          ) : null}
          <TextField
            label={t('smartReturn.home')}
            placeholder={t('smartReturn.homeLabelPlaceholder')}
            value={label}
            onChangeText={onChangeLabel}
          />
          {saveError ? (
            <AppText
              variant="bodySm"
              color={colors.error}
              accessibilityRole="alert"
              accessibilityLiveRegion="polite"
            >
              {saveError}
            </AppText>
          ) : null}
          <Button
            label={t('common.save')}
            disabled={!chosen}
            loading={saving}
            onPress={() => void save()}
          />
        </View>
      </KeyboardSpace>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 20, gap: 12 },
  scroll: { padding: 20, paddingTop: 6, gap: 12 },
  rowCard: {},
  rowBetween: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  rowLabels: { flex: 1, gap: 3 },
  sectionCard: { gap: 12 },
  homeStatus: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  timeRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  leadRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  privacyCard: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  privacyText: { flex: 1 },
  pickerSafe: { flex: 1 },
  pickerMapWrap: { flex: 1, margin: 16, borderRadius: 20, overflow: 'hidden' },
  pickerMap: { flex: 1 },
  pickerPin: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 30,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pickerLocate: { position: 'absolute', right: 12, bottom: 12 },
  pickerFooter: { padding: 16, paddingTop: 0, gap: 12 },
});
