import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { VEHICLE_TYPES, type VehicleProfile, type VehicleType } from '@parkio/types';
import { canonicalPlate, isValidPlate, PLATE_MAX_LENGTH } from '@parkio/validation';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { KeyboardSpace } from '@/components/ui/KeyboardSpace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { meKeys } from '@/data/keys';
import { myVehicleQueryOptions } from '@/data/query-options/me';
import { useSessionMutation } from '@/data/useSessionMutation';
import { useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { usersApi } from '@/services/api';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

const VEHICLE_ICONS: Record<VehicleType, React.ComponentProps<typeof Chip>['icon']> = {
  MOTORCYCLE: 'motorbike',
  SMALL_CAR: 'car-hatchback',
  SEDAN: 'car',
  SUV: 'car-estate',
  VAN: 'van-utility',
  TRUCK: 'truck-outline',
};

/**
 * Whether the plate in the field differs from `stored` as user-service compares plates (C15): in the
 * normalised form on both sides, so a plate stored before the rule and typed again is no change.
 */
function plateChanged(typed: string, stored: string | null | undefined): boolean {
  return canonicalPlate(typed) !== canonicalPlate(stored ?? '');
}

export default function VehicleScreen() {
  const theme = useTheme();
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const insets = useSafeAreaInsets();
  const { colors } = theme;

  const vehicle = useQuery(myVehicleQueryOptions());
  // Save replaces the whole vehicle, so the form needs the stored one first.
  const screenState = queryScreenState(vehicle);
  const [type, setType] = useState<VehicleType | null>(null);
  const [plate, setPlate] = useState('');
  const [plateError, setPlateError] = useState<string | null>(null);
  // The stored vehicle the form was last filled from. A field still equal to it follows every
  // newer stored value (a refetch, or this form's own save); a field the user changed keeps theirs.
  const loaded = useRef<{ vehicleType: VehicleType | null; plate: string } | null>(null);

  useEffect(() => {
    if (!vehicle.data) return;
    const stored = { vehicleType: vehicle.data.vehicleType, plate: vehicle.data.plate ?? '' };
    const before = loaded.current;
    loaded.current = stored;
    setType((current) => (before === null || current === before.vehicleType ? stored.vehicleType : current));
    setPlate((current) =>
      before === null || !plateChanged(current, before.plate) ? stored.plate : current,
    );
  }, [vehicle.data]);

  const save = useSessionMutation({
    // `sentPlate`: the plate as typed when Save was pressed.
    mutationFn: (_sentPlate: string) => {
      // The request replaces the whole vehicle: a field the user did not touch takes the latest
      // stored value, so a change made elsewhere is not written back with an older one. An untouched
      // plate goes back as stored, which the server accepts even when it was stored before the rule.
      const before = loaded.current;
      const latest = queryClient.getQueryData<VehicleProfile>(meKeys.vehicle());
      const typeTouched = before === null || type !== before.vehicleType;
      const plateTouched = before === null || plateChanged(plate, before.plate);
      return usersApi.upsertMyVehicle({
        vehicleType: typeTouched || !latest ? type : latest.vehicleType,
        plate: plateTouched || !latest ? canonicalPlate(plate) || null : latest.plate,
      });
    },
    onSuccess: (updated, sentPlate) => {
      queryClient.setQueryData(meKeys.vehicle(), updated);
      // Show the plate as stored ("35abc123" is stored as "35ABC123"), unless the user typed since.
      setPlate((current) => (current === sentPlate ? (updated.plate ?? '') : current));
      toast.show(t('profile.vehicle.saved'), 'success');
    },
    onError: (error) => toast.show(describeApiError(error, t).message, 'error'),
  });

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.background }]} edges={['top']}>
      <ScreenHeader title={t('profile.vehicle.title')} />
      {screenState === 'offline' || screenState === 'error' ? (
        <QueryFailureState
          state={screenState}
          error={vehicle.error}
          title={t('profile.vehicle.loadError')}
          onRetry={() => void vehicle.refetch()}
        />
      ) : screenState === 'loading' ? (
        <View style={styles.loading}>
          <Skeleton height={72} radius={16} />
          <Skeleton height={110} radius={16} />
        </View>
      ) : (
        <KeyboardSpace>
          <ScrollView
            contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + 24 }]}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
          >
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {t('profile.vehicle.hint')}
            </AppText>
            <AppText variant="bodySm" color={colors.onSurfaceVariant}>
              {t('profile.vehicle.type')}
            </AppText>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
              {VEHICLE_TYPES.map((candidate) => (
                <Chip
                  key={candidate}
                  icon={VEHICLE_ICONS[candidate]}
                  label={t(`profile.vehicle.${candidate}`)}
                  selected={type === candidate}
                  onPress={() => {
                    const next = type === candidate ? null : candidate;
                    setType(next);
                    if (next === 'TRUCK' && Platform.OS === 'ios') {
                      // #811: iOS has no live regions, so say the note out loud when Truck is picked.
                      // Android reads it through the note's live region; announcing too would read it twice.
                      AccessibilityInfo.announceForAccessibility(t('profile.vehicle.truckNote'));
                    }
                  }}
                />
              ))}
            </ScrollView>
            <AppText variant="labelSm" color={colors.onSurfaceVariant}>
              {t('profile.vehicle.matchHint')}
            </AppText>
            {type === 'TRUCK' ? (
              // #811: a truck has no size of its own in the share form, only "Tüm araçlar" fits it.
              <AppText variant="bodySm" color={colors.onSurfaceVariant} accessibilityLiveRegion="polite">
                {t('profile.vehicle.truckNote')}
              </AppText>
            ) : null}
            <TextField
              label={t('profile.vehicle.plate')}
              placeholder={t('profile.vehicle.platePlaceholder')}
              autoCapitalize="characters"
              value={plate}
              onChangeText={(text) => {
                setPlate(text);
                setPlateError(null);
              }}
              maxLength={PLATE_MAX_LENGTH}
              helper={t('profile.vehicle.plateRule')}
              error={plateError}
            />
            <Button
              label={t('common.save')}
              onPress={() => {
                // Only a plate the user changed is checked: one stored before the rule is sent back as stored.
                // The check is on the upper-cased form, which can be longer than the typed one ("ß").
                const before = loaded.current;
                if ((before === null || plateChanged(plate, before.plate)) && !isValidPlate(plate)) {
                  setPlateError(t('profile.vehicle.plateInvalid'));
                  return;
                }
                save.mutate(plate);
              }}
              loading={save.isPending}
            />
          </ScrollView>
        </KeyboardSpace>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 20, gap: 12 },
  scroll: { padding: 20, paddingTop: 8, gap: 14 },
  // The scroll view cuts what lies outside of it, also the room around a chip that takes presses.
  chips: { gap: 8, paddingVertical: 6 },
});
