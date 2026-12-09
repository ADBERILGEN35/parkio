import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, ScrollView, StyleSheet, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { VEHICLE_TYPES, type VehicleType } from '@parkio/types';
import { QueryFailureState, queryScreenState } from '@/components/feedback/QueryFailureState';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Chip } from '@/components/ui/Chip';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Skeleton } from '@/components/ui/Skeleton';
import { TextField } from '@/components/ui/TextField';
import { meKeys } from '@/data/keys';
import { myVehicleQueryOptions } from '@/data/query-options/me';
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
  // Whether the user has changed the form: until then a refetch with a newer stored vehicle
  // replaces the cached one the form was filled from, so Save cannot send the older one back.
  const edited = useRef(false);

  useEffect(() => {
    if (vehicle.data && !edited.current) {
      setType(vehicle.data.vehicleType);
      setPlate(vehicle.data.plate ?? '');
    }
  }, [vehicle.data]);

  const save = useMutation({
    mutationFn: () =>
      usersApi.upsertMyVehicle({
        vehicleType: type,
        plate: plate.trim() || null,
      }),
    onSuccess: (updated) => {
      edited.current = false;
      queryClient.setQueryData(meKeys.vehicle(), updated);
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
                  edited.current = true;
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
            onChangeText={(value) => {
              edited.current = true;
              setPlate(value);
            }}
            maxLength={16}
          />
          <Button label={t('common.save')} onPress={() => save.mutate()} loading={save.isPending} />
        </ScrollView>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  loading: { padding: 20, gap: 12 },
  scroll: { padding: 20, paddingTop: 8, gap: 14 },
  chips: { gap: 8, paddingVertical: 2 },
});
