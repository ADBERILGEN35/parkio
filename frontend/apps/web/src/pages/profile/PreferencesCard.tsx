import { zodResolver } from '@hookform/resolvers/zod';
import type { UserPreference } from '@parkio/types';
import { Button, Icon, LoadingState } from '@parkio/ui';
import { preferencesUpdateSchema } from '@parkio/validation';
import { useEffect, useId, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useMyPreferencesQuery } from '@/data/hooks/useMeQueries';
import { useLocaleStore } from '@/i18n/localeStore';
import {
  getProductAnalyticsConsent,
  setProductAnalyticsConsent,
} from '@/services/productAnalytics';
import { useFollowServerValues } from './useFollowServerValues';
import { usePendingSaves, useSavePreferences } from './useSavePreferences';

/**
 * The switch governs push notifications only; the language and the Smart Return search distance
 * are saved by their own controls.
 */
const notificationsFormSchema = preferencesUpdateSchema.pick({ notificationsEnabled: true });
type NotificationsFormValues = { notificationsEnabled: boolean };

export function PreferencesCard() {
  const { t } = useTranslation('settings');
  const query = useMyPreferencesQuery();

  return (
    <SettingsSectionCard
      title={t('preferences.title')}
      icon="notifications"
      description={t('preferences.description')}
    >
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <PreferencesForm preferences={query.data} />
      )}
    </SettingsSectionCard>
  );
}

function PreferencesForm({ preferences }: { preferences: UserPreference }) {
  const { t } = useTranslation('settings');
  const syncFromServer = useLocaleStore((s) => s.syncFromServer);
  const pendingLanguages = usePendingSaves('preferredLocale');
  const notificationsHintId = useId();

  useEffect(() => {
    // While a choice is on its way, the stored language is an older one: the page stays in the chosen.
    if (preferences.preferredLocale && pendingLanguages().length === 0) {
      syncFromServer(preferences.preferredLocale);
    }
  }, [pendingLanguages, preferences.preferredLocale, syncFromServer]);

  const mutation = useSavePreferences('notificationsEnabled', { announce: true, showsFailure: true });

  const serverValues = useMemo<NotificationsFormValues>(
    () => ({ notificationsEnabled: preferences.notificationsEnabled }),
    [preferences.notificationsEnabled],
  );

  const {
    register,
    handleSubmit,
    setValue,
    reset,
    getValues,
    formState: { isDirty },
  } = useForm<NotificationsFormValues>({
    resolver: zodResolver(notificationsFormSchema),
    defaultValues: serverValues,
  });

  // Newer server data (a save, a refetch, another tab) replaces the fields the user has not changed.
  useFollowServerValues(
    { getValues, reset, setValue },
    serverValues,
    undefined,
    mutation.isError ? undefined : mutation.variables,
  );

  const [analyticsOptIn, setAnalyticsOptIn] = useState(
    () => getProductAnalyticsConsent() === 'granted',
  );

  const onAnalyticsConsentChange = (checked: boolean) => {
    setAnalyticsOptIn(checked);
    void setProductAnalyticsConsent(checked ? 'granted' : 'denied');
  };

  const onSubmit = handleSubmit((values) => mutation.mutate(values));

  return (
    <form onSubmit={onSubmit} noValidate>
      <fieldset className="m-0 flex min-w-0 flex-col gap-md border-0 p-0">
        <div className="flex flex-col gap-xs">
          <label className="flex items-center gap-sm text-body-md text-on-surface">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
              aria-describedby={notificationsHintId}
              {...register('notificationsEnabled')}
            />
            {t('preferences.notificationsEnabled')}
          </label>
          <p id={notificationsHintId} className="m-0 text-label-sm text-on-surface-variant">
            {t('preferences.notificationsHint')}
          </p>
        </div>
        <label className="flex items-center gap-sm text-body-md text-on-surface">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
            checked={analyticsOptIn}
            onChange={(event) => onAnalyticsConsentChange(event.target.checked)}
            data-testid="product-analytics-consent"
          />
          {t('preferences.analyticsConsent')}
        </label>
        {mutation.isError ? (
          <FriendlyApiErrorMessage error={mutation.error} fallback={t('preferences.saveError')} />
        ) : null}
        {mutation.isSuccess && !isDirty ? (
          <p className="m-0 flex items-center gap-xs text-label-sm text-secondary">
            <Icon name="check_circle" className="text-[0.875rem] leading-none" />
            {t('actions.saved', { ns: 'common' })}
          </p>
        ) : null}
        <Button type="submit" busy={mutation.isPending} className="self-start">
          {mutation.isPending ? t('preferences.saving') : t('preferences.save')}
        </Button>
      </fieldset>
    </form>
  );
}
