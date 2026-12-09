import { zodResolver } from '@hookform/resolvers/zod';
import type { Profile, UpdateProfileRequest } from '@parkio/types';
import { Button, Icon, Input, LoadingState } from '@parkio/ui';
import { profileUpdateSchema, type ProfileUpdateFormValues } from '@parkio/validation';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useMyProfileQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { showError, showSuccess } from '@/lib/toast';
import { useFollowServerValues } from './useFollowServerValues';

export function ProfileDetailsCard() {
  const { t } = useTranslation('settings');
  const query = useMyProfileQuery();

  return (
    <SettingsSectionCard
      title={t('profile.title')}
      icon="person"
      description={t('profile.description')}
    >
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} />
      ) : (
        <ProfileForm profile={query.data} />
      )}
    </SettingsSectionCard>
  );
}

function ProfileForm({ profile }: { profile: Profile }) {
  const { usersApi } = useParkioSdk();
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: usersApi.updateMyProfile,
    onSuccess: (profile) => {
      queryClient.setQueryData(meKeys.profile(), profile);
      showSuccess(t('profile.savedToast'));
    },
    onError: () => showError(t('profile.saveError')),
  });

  const serverValues = useMemo<ProfileUpdateFormValues>(
    () => ({
      displayName: profile.displayName ?? '',
      phoneNumber: profile.phoneNumber ?? '',
      city: profile.city ?? '',
    }),
    [profile.displayName, profile.phoneNumber, profile.city],
  );

  const {
    register,
    handleSubmit,
    reset,
    getValues,
    setValue,
    setError,
    formState: { errors, isDirty },
  } = useForm<ProfileUpdateFormValues>({
    resolver: zodResolver(profileUpdateSchema),
    defaultValues: serverValues,
  });

  // Newer server data (a save, a refetch, another tab) replaces the fields the user has not changed.
  useFollowServerValues({ getValues, reset, setValue }, serverValues);

  // The PATCH carries only the fields that differ from the stored profile: absent means "leave
  // unchanged", and an empty string clears the phone number or the city.
  const onSubmit = handleSubmit((values) => {
    if (values.displayName === '' && serverValues.displayName !== '') {
      setError('displayName', { message: t('profile.displayNameRequired') });
      return;
    }
    const body: UpdateProfileRequest = {};
    if (values.displayName !== serverValues.displayName) body.displayName = values.displayName;
    if (values.phoneNumber !== serverValues.phoneNumber) body.phoneNumber = values.phoneNumber;
    if (values.city !== serverValues.city) body.city = values.city;
    if (Object.keys(body).length === 0) return;
    mutation.mutate(body);
  });

  const profileBasics = [
    { label: t('profile.displayName'), complete: Boolean(profile.displayName?.trim()) },
    { label: t('profile.phoneNumber'), complete: Boolean(profile.phoneNumber?.trim()) },
    { label: t('profile.city'), complete: Boolean(profile.city?.trim()) },
  ];
  const completedBasics = profileBasics.filter((item) => item.complete).length;
  const missingBasics = profileBasics.filter((item) => !item.complete).map((item) => item.label);

  return (
    <form onSubmit={onSubmit}>
      <fieldset disabled={mutation.isPending} className="m-0 flex flex-col gap-md border-0 p-0">
        <div className="rounded-2xl bg-surface-container p-md">
          <p className="m-0 flex items-center gap-xs text-label-md font-semibold text-on-surface">
            <Icon name="task_alt" className="text-[16px] leading-none text-primary" />
            {t('profile.basics', { done: completedBasics, total: profileBasics.length })}
          </p>
          <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
            {missingBasics.length > 0
              ? t('profile.missing', { items: missingBasics.join(', ') })
              : t('profile.basicsComplete')}
          </p>
        </div>
        <Input label={t('profile.displayName')} error={errors.displayName?.message} {...register('displayName')} />
        <Input label={t('profile.phoneNumber')} autoComplete="tel" error={errors.phoneNumber?.message} {...register('phoneNumber')} />
        <Input label={t('profile.city')} error={errors.city?.message} {...register('city')} />
        {mutation.isError ? <FriendlyApiErrorMessage error={mutation.error} /> : null}
        {mutation.isSuccess && !isDirty ? (
          <p className="m-0 flex items-center gap-xs text-label-sm text-secondary">
            <Icon name="check_circle" className="text-[14px] leading-none" />
            {t('actions.saved', { ns: 'common' })}
          </p>
        ) : null}
        <Button type="submit" disabled={mutation.isPending || !isDirty} className="self-start">
          {mutation.isPending ? t('profile.saving') : t('profile.save')}
        </Button>
      </fieldset>
    </form>
  );
}
