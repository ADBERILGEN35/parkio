import type { ParkioLocale } from '@parkio/types';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { meKeys } from '@/data/keys';
import { useLocaleStore } from '@/i18n/localeStore';
import { showError } from '@/lib/toast';
import { ChipRadioGroup } from './ChipRadioGroup';

const LANGUAGES = [
  { value: 'tr', labelKey: 'language.turkish' },
  { value: 'en', labelKey: 'language.english' },
] as const satisfies readonly { value: ParkioLocale; labelKey: string }[];

/**
 * The app language, in the first profile section where people look for it. It applies at once and
 * is saved on its own, apart from the notification preferences form. The arrow keys move between
 * the languages, as in any radio group.
 */
export function LanguageCard() {
  const { usersApi } = useParkioSdk();
  const { t, i18n } = useTranslation('settings');
  const queryClient = useQueryClient();
  // The language the page is shown in is the one selected.
  const locale = i18n.language;
  const setLocale = useLocaleStore((s) => s.setLocale);
  const save = useMutation({
    mutationFn: usersApi.updateMyPreferences,
    onSuccess: (next) => queryClient.setQueryData(meKeys.preferences(), next),
    onError: () => showError(t('preferences.saveError')),
  });

  const choose = (next: ParkioLocale) => {
    if (next === locale) return;
    setLocale(next);
    save.mutate({ preferredLocale: next });
  };

  return (
    <SettingsSectionCard title={t('language.label')} description={t('language.description')}>
      <ChipRadioGroup
        label={t('language.aria')}
        options={LANGUAGES.map((option) => ({ value: option.value, label: t(option.labelKey) }))}
        value={locale as ParkioLocale}
        onChange={choose}
      />
    </SettingsSectionCard>
  );
}
