import { LoadingState } from '@parkio/ui';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useMyPreferencesQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';
import { ChipRadioGroup } from './ChipRadioGroup';

/** The distances offered, in metres; the phone app offers the same. */
export const SMART_RETURN_DISTANCE_PRESETS: readonly number[] = [300, 600, 1000, 1500, 2500];

/** The presets, and the stored distance among them in order when it is none of them. */
export function smartReturnDistanceOptions(stored: number): number[] {
  const options = [...SMART_RETURN_DISTANCE_PRESETS];
  if (!options.includes(stored)) options.push(stored);
  return options.sort((a, b) => a - b);
}

/** A distance as the glossary writes radii: "600 m", "1 km", "1,5 km" ("1.5 km" in English). */
export function formatSearchDistance(meters: number, locale: string): string {
  if (meters < 1000) return `${meters} m`;
  const km = (meters / 1000).toFixed(1).replace(/\.0$/, '');
  return `${locale === 'tr' ? km.replace('.', ',') : km} km`;
}

/**
 * How far from home Smart Return looks for a free spot near the return time. It is the stored
 * preferred radius; a choice is saved at once.
 */
export function SmartReturnDistanceCard() {
  const { t } = useTranslation('settings');
  const query = useMyPreferencesQuery();

  return (
    <SettingsSectionCard
      title={t('smartReturn.distanceTitle')}
      icon="tune"
      description={t('smartReturn.distanceHelp')}
    >
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <DistanceChoice stored={query.data.preferredRadiusMeters} />
      )}
    </SettingsSectionCard>
  );
}

function DistanceChoice({ stored }: { stored: number }) {
  const { usersApi } = useParkioSdk();
  const { t, i18n } = useTranslation('settings');
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (preferredRadiusMeters: number) => usersApi.updateMyPreferences({ preferredRadiusMeters }),
    // One save after the other, so the last choice is the one stored.
    scope: { id: 'smart-return-distance' },
    onSuccess: (next) => {
      queryClient.setQueryData(meKeys.preferences(), next);
      showSuccess(t('preferences.savedToast'));
    },
    onError: () => showError(t('preferences.saveError')),
  });
  // The choice shows as selected while it is being saved.
  const selected = save.isPending && save.variables !== undefined ? save.variables : stored;

  return (
    <ChipRadioGroup
      label={t('smartReturn.distanceTitle')}
      options={smartReturnDistanceOptions(stored).map((meters) => ({
        value: meters,
        label: formatSearchDistance(meters, i18n.language),
      }))}
      value={selected}
      onChange={(meters) => save.mutate(meters)}
    />
  );
}
