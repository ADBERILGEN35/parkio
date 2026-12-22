import { LoadingState } from '@parkio/ui';
import { notifyManager, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore, useAuthStoreApi } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useMyPreferencesQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';
import { ChipRadioGroup } from './ChipRadioGroup';

/** How long a choice rests before it is saved, so the arrow keys can walk past distances. */
const SETTLE_MS = 600;

/** Names an account's saves in the mutation cache, where one goes on after the user has left the card. */
const saveKey = (accountId: string | undefined) => ['smart-return-distance', accountId];

/** The distances offered, in metres; the phone app offers the same. */
const SMART_RETURN_DISTANCE_PRESETS: readonly number[] = [300, 600, 1000, 1500, 2500];

/** The presets, and the stored distance among them in order when it is none of them. */
function smartReturnDistanceOptions(stored: number): number[] {
  const options = [...SMART_RETURN_DISTANCE_PRESETS];
  if (!options.includes(stored)) options.push(stored);
  return options.sort((a, b) => a - b);
}

/** A distance as the glossary writes radii: "600 m", "1 km", "1,5 km" ("1.5 km" in English). */
function formatSearchDistance(meters: number, locale: string): string {
  if (meters < 1000) return `${meters} m`;
  const km = (meters / 1000).toFixed(1).replace(/\.0$/, '');
  return `${locale === 'tr' ? km.replace('.', ',') : km} km`;
}

/**
 * The distance on its way to the server, the last one if there are several; also when the card was
 * left and opened again since. TanStack's `useMutationState` does the same, but every page would load it.
 */
function useDistanceBeingSaved(accountId: string | undefined): number | undefined {
  const saves = useQueryClient().getMutationCache();
  return useSyncExternalStore(
    // In the queue that also brings the saved preferences to the page, so they arrive together.
    useCallback((onChange) => saves.subscribe(notifyManager.batchCalls(() => onChange())), [saves]),
    () =>
      saves.findAll({ mutationKey: saveKey(accountId), status: 'pending' }).at(-1)?.state.variables as
        | number
        | undefined,
  );
}

/**
 * How far from home Smart Return looks for a free spot near the return time. It is the stored
 * preferred radius; a choice is saved once it has rested, or when the user leaves the card.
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
  const accountId = useAuthStore((state) => state.user?.id);
  const authStore = useAuthStoreApi();
  // A save can outlive a sign-out, and another account can be signed in by the time it goes out or is
  // answered.
  const isStillSignedIn = () => authStore.getState().user?.id === accountId;
  const { mutate } = useMutation({
    mutationKey: saveKey(accountId),
    mutationFn: async (preferredRadiusMeters: number) => {
      if (!isStillSignedIn()) throw new Error('The account of this choice is no longer signed in.');
      return usersApi.updateMyPreferences({ preferredRadiusMeters });
    },
    // One save after the other, so the last choice is the one stored.
    scope: { id: 'smart-return-distance' },
    onSuccess: async (next) => {
      if (!isStillSignedIn()) return;
      // A reload that began before this save would bring the older distance back.
      await queryClient.cancelQueries({ queryKey: meKeys.preferences(), exact: true });
      queryClient.setQueryData(meKeys.preferences(), next);
      showSuccess(t('preferences.savedToast'));
    },
    onError: () => {
      if (!isStillSignedIn()) return;
      showError(t('preferences.saveError'));
      // The server may have stored it all the same, with only its answer lost.
      void queryClient.invalidateQueries({ queryKey: meKeys.preferences(), exact: true });
    },
  });
  // What the server holds once the save under way is done.
  const settled = useDistanceBeingSaved(accountId) ?? stored;
  const settledRef = useRef(settled);
  useEffect(() => {
    settledRef.current = settled;
  }, [settled]);
  // A choice resting before its save, shown as selected at once.
  const [resting, setResting] = useState<number | null>(null);
  const pending = useRef<{ meters: number; timer: ReturnType<typeof setTimeout> } | null>(null);

  const saveResting = useCallback(() => {
    const choice = pending.current;
    if (!choice) return;
    clearTimeout(choice.timer);
    pending.current = null;
    setResting(null);
    // Back on the distance that is stored anyway: nothing to save, and nothing to report as saved.
    // After a lost answer the page does not know what is stored until it has loaded it again.
    const inDoubt = queryClient.getQueryState(meKeys.preferences())?.isInvalidated;
    if (inDoubt || choice.meters !== settledRef.current) mutate(choice.meters);
  }, [mutate, queryClient]);

  // A choice made just before leaving the card is saved all the same.
  useEffect(() => saveResting, [saveResting]);

  const choose = (meters: number) => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = { meters, timer: setTimeout(saveResting, SETTLE_MS) };
    setResting(meters);
  };

  // The choice shows as selected while it rests and while it is being saved.
  const selected = resting ?? settled;

  return (
    <ChipRadioGroup
      label={t('smartReturn.distanceTitle')}
      options={smartReturnDistanceOptions(stored).map((meters) => ({
        value: meters,
        label: formatSearchDistance(meters, i18n.language),
      }))}
      value={selected}
      onChange={choose}
    />
  );
}
