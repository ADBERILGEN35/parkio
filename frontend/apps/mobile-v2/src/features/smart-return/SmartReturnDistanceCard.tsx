import { StyleSheet, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { UserPreference } from '@parkio/types';
import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Chip } from '@/components/ui/Chip';
import { Skeleton } from '@/components/ui/Skeleton';
import { SpokenText } from '@/components/ui/Spoken';
import { meKeys } from '@/data/keys';
import { myPreferencesQueryOptions } from '@/data/query-options/me';
import { useSessionMutation } from '@/data/useSessionMutation';
import { useLocale, useT } from '@/i18n/LocaleProvider';
import { describeApiError } from '@/lib/apiErrors';
import { formatRadius } from '@/lib/time';
import { usersApi } from '@/services/api';
import { useToast } from '@/providers/ToastProvider';
import { useTheme } from '@/theme/ThemeProvider';

/** The distances offered on web and mobile alike (D-H1). */
export const SMART_RETURN_DISTANCE_PRESETS: readonly number[] = [300, 600, 1000, 1500, 2500];

/** The presets plus the stored value when it is not one of them, shortest first. */
export function smartReturnDistanceOptions(stored: number | null | undefined): number[] {
  const options = [...SMART_RETURN_DISTANCE_PRESETS];
  if (typeof stored === 'number' && Number.isFinite(stored) && !options.includes(stored)) {
    options.push(stored);
  }
  return options.sort((a, b) => a - b);
}

/** A distance as chosen: a value the web stored to the metre is not rounded to a tenth of a kilometre. */
function formatDistance(meters: number, locale: 'tr' | 'en'): string {
  return meters % 100 === 0 ? formatRadius(meters, locale) : `${meters} m`;
}

/**
 * D-H1: the stored "preferred radius" (`preferredRadiusMeters`) is the distance Smart Return searches
 * around home and nothing else, so it is set here under that name. The server has no level cap on it,
 * so none is applied; the map keeps its own radius.
 */
export function SmartReturnDistanceCard() {
  const theme = useTheme();
  const t = useT();
  const { locale } = useLocale();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { colors } = theme;
  const preferences = useQuery(myPreferencesQueryOptions());

  const update = useSessionMutation({
    mutationFn: (preferredRadiusMeters: number) => usersApi.updateMyPreferences({ preferredRadiusMeters }),
    onSuccess: (updated: UserPreference) => queryClient.setQueryData(meKeys.preferences(), updated),
    onError: (error) => toast.show(describeApiError(error, t).message, 'error'),
  });

  const stored = preferences.data?.preferredRadiusMeters;

  return (
    <Card style={styles.card}>
      <View style={styles.labels}>
        <AppText variant="titleMd" accessibilityRole="header">
          {t('smartReturn.distance')}
        </AppText>
        <AppText variant="bodySm" color={colors.onSurfaceVariant}>
          {t('smartReturn.distanceHint')}
        </AppText>
      </View>
      {preferences.data ? (
        <View style={styles.chips}>
          {smartReturnDistanceOptions(stored).map((meters) => (
            <Chip
              key={meters}
              label={formatDistance(meters, locale)}
              size="sm"
              selected={stored === meters}
              disabled={update.isPending}
              onPress={() => {
                if (stored !== meters) update.mutate(meters);
              }}
            />
          ))}
        </View>
      ) : preferences.isError ? (
        <View style={styles.failure}>
          <SpokenText variant="bodySm" color={colors.error}>
            {t('smartReturn.distance.loadError')}
          </SpokenText>
          <Button
            label={t('common.retry')}
            variant="tonal"
            size="sm"
            block={false}
            onPress={() => void preferences.refetch()}
          />
        </View>
      ) : (
        <Skeleton height={32} radius={16} />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  card: { gap: 12 },
  labels: { gap: 3 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  failure: { gap: 8, alignItems: 'flex-start' },
});
