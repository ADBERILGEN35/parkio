import { zodResolver } from '@hookform/resolvers/zod';
import type { ParkioLocale, UserPreference } from '@parkio/types';
import { Button, Icon, Input, LoadingState } from '@parkio/ui';
import {
  PREFERRED_RADIUS_MAX_METERS,
  PREFERRED_RADIUS_MIN_METERS,
  preferencesUpdateSchema,
  type PreferencesUpdateFormValues,
} from '@parkio/validation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useMyPreferencesQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { useLocaleStore } from '@/i18n/localeStore';
import { fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { showError, showSuccess } from '@/lib/toast';
import {
  getProductAnalyticsConsent,
  setProductAnalyticsConsent,
} from '@/services/productAnalytics';
import { useFollowServerValues } from './useFollowServerValues';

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
        <FriendlyApiErrorMessage error={query.error} />
      ) : (
        <PreferencesForm preferences={query.data} />
      )}
    </SettingsSectionCard>
  );
}

function PreferencesForm({ preferences }: { preferences: UserPreference }) {
  const { usersApi } = useParkioSdk();
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const setLocale = useLocaleStore((s) => s.setLocale);
  const syncFromServer = useLocaleStore((s) => s.syncFromServer);
  const locale = useLocaleStore((s) => s.locale);

  useEffect(() => {
    if (preferences.preferredLocale) {
      syncFromServer(preferences.preferredLocale);
    }
  }, [preferences.preferredLocale, syncFromServer]);

  const mutation = useMutation({
    mutationFn: usersApi.updateMyPreferences,
    onSuccess: (next) => {
      queryClient.setQueryData(meKeys.preferences(), next);
      showSuccess(t('preferences.savedToast'));
    },
    onError: () => showError(t('preferences.saveError')),
  });
  // The language applies at once and is saved on its own, so it must not report the rest of the
  // form as saved.
  const localeMutation = useMutation({
    mutationFn: usersApi.updateMyPreferences,
    onSuccess: (next) => queryClient.setQueryData(meKeys.preferences(), next),
    onError: () => showError(t('preferences.saveError')),
  });

  const serverValues = useMemo<PreferencesUpdateFormValues>(
    () => ({
      preferredLocale: preferences.preferredLocale ?? locale,
      preferredRadiusMeters: preferences.preferredRadiusMeters,
      notificationsEnabled: preferences.notificationsEnabled,
    }),
    [preferences.preferredLocale, preferences.preferredRadiusMeters, preferences.notificationsEnabled, locale],
  );

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    reset,
    getValues,
    formState: { errors, isDirty },
  } = useForm<PreferencesUpdateFormValues>({
    resolver: zodResolver(preferencesUpdateSchema),
    defaultValues: serverValues,
  });

  // Newer server data (a save, a refetch, another tab) replaces the fields the user has not changed.
  useFollowServerValues({ getValues, reset, setValue }, serverValues);

  const preferredLocale = watch('preferredLocale') ?? locale;
  const [analyticsOptIn, setAnalyticsOptIn] = useState(
    () => getProductAnalyticsConsent() === 'granted',
  );

  const onLocaleChange = (next: ParkioLocale) => {
    setValue('preferredLocale', next, { shouldDirty: true, shouldValidate: true });
    setLocale(next);
    if (isAuthenticated) {
      localeMutation.mutate({ preferredLocale: next });
    }
  };

  const onAnalyticsConsentChange = (checked: boolean) => {
    setAnalyticsOptIn(checked);
    void setProductAnalyticsConsent(checked ? 'granted' : 'denied');
  };

  const onSubmit = handleSubmit((values) => mutation.mutate(values));

  const radius = Number(watch('preferredRadiusMeters'));
  const sliderValue = Number.isFinite(radius)
    ? Math.min(PREFERRED_RADIUS_MAX_METERS, Math.max(PREFERRED_RADIUS_MIN_METERS, radius))
    : PREFERRED_RADIUS_MIN_METERS;
  // Radii drop a zero decimal ("2 km", "1,5 km"); Turkish takes the decimal comma (#680).
  const radiusKm = (radius / 1000).toFixed(1).replace(/\.0$/, '');
  const radiusLabel = Number.isFinite(radius)
    ? radius >= 1000
      ? `${locale === 'tr' ? radiusKm.replace('.', ',') : radiusKm} km`
      : `${radius} m`
    : '—';

  return (
    // The schema explains a refused radius in the app language; the browser would use its own.
    <form onSubmit={onSubmit} noValidate>
      <fieldset disabled={mutation.isPending} className="m-0 flex flex-col gap-md border-0 p-0">
        <div className="flex flex-col gap-xs">
          <span className="text-label-md font-semibold text-on-surface">{t('language.label')}</span>
          <p className="m-0 text-label-sm text-on-surface-variant">{t('language.description')}</p>
          <div
            role="radiogroup"
            aria-label={t('language.aria')}
            className="mt-xs flex flex-wrap gap-sm"
          >
            {(
              [
                { value: 'tr' as const, label: t('language.turkish') },
                { value: 'en' as const, label: t('language.english') },
              ] as const
            ).map((option) => {
              const selected = preferredLocale === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => onLocaleChange(option.value)}
                  className={
                    selected
                      ? 'rounded-full bg-primary-container px-md py-sm text-label-md font-semibold text-on-primary-container'
                      : 'rounded-full bg-surface-container px-md py-sm text-label-md font-medium text-on-surface hover:bg-surface-container-high'
                  }
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex flex-col gap-xs">
          <div className="flex items-baseline justify-between gap-sm">
            <span className="text-label-md font-semibold text-on-surface">
              {t('preferences.radiusLabel')}
            </span>
            <span className="text-label-md font-semibold text-primary">{radiusLabel}</span>
          </div>
          <input
            type="range"
            min={PREFERRED_RADIUS_MIN_METERS}
            max={PREFERRED_RADIUS_MAX_METERS}
            step={100}
            value={sliderValue}
            onChange={(event) =>
              setValue('preferredRadiusMeters', Number(event.target.value), {
                shouldValidate: true,
                shouldDirty: true,
              })
            }
            className="w-full accent-primary"
            aria-label={t('preferences.radiusSliderAria')}
          />
          <Input
            label={t('preferences.radiusMeters')}
            type="number"
            inputMode="numeric"
            min={PREFERRED_RADIUS_MIN_METERS}
            max={PREFERRED_RADIUS_MAX_METERS}
            error={fieldErrorMessage(t, errors.preferredRadiusMeters, {
              label: t('preferences.radiusMeters'),
              kind: 'number',
              min: PREFERRED_RADIUS_MIN_METERS,
              max: PREFERRED_RADIUS_MAX_METERS,
            })}
            {...register('preferredRadiusMeters')}
          />
          <p className="m-0 text-label-sm text-on-surface-variant">
            {t('preferences.radiusHelp', {
              min: PREFERRED_RADIUS_MIN_METERS,
              maxKm: (PREFERRED_RADIUS_MAX_METERS / 1000).toFixed(0),
            })}
          </p>
        </div>
        <label className="flex items-center gap-sm text-body-md text-on-surface">
          <input
            type="checkbox"
            className="h-4 w-4 rounded border-outline-variant text-primary focus:ring-primary"
            {...register('notificationsEnabled')}
          />
          {t('preferences.notificationsEnabled')}
        </label>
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
        {mutation.isError ? <FriendlyApiErrorMessage error={mutation.error} /> : null}
        {mutation.isSuccess && !isDirty ? (
          <p className="m-0 flex items-center gap-xs text-label-sm text-secondary">
            <Icon name="check_circle" className="text-[14px] leading-none" />
            {t('actions.saved', { ns: 'common' })}
          </p>
        ) : null}
        <Button type="submit" disabled={mutation.isPending} className="self-start">
          {mutation.isPending ? t('preferences.saving') : t('preferences.save')}
        </Button>
      </fieldset>
    </form>
  );
}
