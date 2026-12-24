import { zodResolver } from '@hookform/resolvers/zod';
import type { Profile, UpdateProfileRequest } from '@parkio/types';
import { Button, Icon, Input } from '@parkio/ui';
import {
  createProfileUpdateSchema,
  isValidPhoneNumber,
  normalizePhoneNumber,
  type ProfileUpdateFormValues,
} from '@parkio/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useMemo } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { useMyProfileQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { TRANSLATED_ERROR, fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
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
        <ProfileFormPlaceholder />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <ProfileForm profile={query.data} />
      )}
    </SettingsSectionCard>
  );
}

/**
 * The form's rows at their final heights while the profile loads, so the account card below does
 * not jump down when the data arrives. Nothing in it can be focused or typed into.
 */
function ProfileFormPlaceholder() {
  const { t } = useTranslation(['settings', 'common']);
  const loading = t('common:actions.loading');
  return (
    <div role="status" aria-label={loading} aria-busy="true">
      <span className="sr-only">{loading}</span>
      <div aria-hidden="true" className="flex flex-col gap-md">
        <div className="rounded-2xl bg-surface-container p-md">
          <p className="m-0 text-label-md">&nbsp;</p>
          <p className="m-0 mt-xs text-label-sm">&nbsp;</p>
        </div>
        <FieldPlaceholder />
        <div className="flex flex-col gap-xs">
          <FieldPlaceholder />
          <p className="m-0 text-label-sm">&nbsp;</p>
        </div>
        <FieldPlaceholder />
        <Button type="button" disabled tabIndex={-1} className="invisible self-start">
          {t('profile.save')}
        </Button>
      </div>
    </div>
  );
}

/** A labelled text field's box model (`Input`), without a field. */
function FieldPlaceholder() {
  return (
    <div className="flex flex-col gap-xs">
      <span className="text-label-sm">&nbsp;</span>
      <div className="animate-pulse rounded-lg bg-surface-container px-md py-sm text-body-md">&nbsp;</div>
    </div>
  );
}

/** What user-service stores for a typed value: the phone without separators (C15), text trimmed. */
function normalizeProfileValue(key: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return key === 'phoneNumber' ? normalizePhoneNumber(value.trim()) : value.trim();
}

function ProfileForm({ profile }: { profile: Profile }) {
  const { usersApi } = useParkioSdk();
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const onPage = useOnPage();
  const mutation = useAccountMutation(meKeys.profile(), {
    mutationFn: usersApi.updateMyProfile,
    onSuccess: (profile) => {
      queryClient.setQueryData(meKeys.profile(), profile);
      showSuccess(t('profile.savedToast'));
    },
    onError: () => {
      if (!onPage.current) showError(t('profile.saveError'));
    },
  });

  const serverValues = useMemo<ProfileUpdateFormValues>(
    () => ({
      displayName: profile.displayName ?? '',
      phoneNumber: profile.phoneNumber ?? '',
      city: profile.city ?? '',
    }),
    [profile.displayName, profile.phoneNumber, profile.city],
  );
  // C22: a new name follows the server rule; the stored one passes as it is, even one saved before it.
  const schema = useMemo(() => createProfileUpdateSchema(profile.displayName), [profile.displayName]);

  const {
    register,
    handleSubmit,
    reset,
    getValues,
    setValue,
    setError,
    formState: { errors, isDirty },
  } = useForm<ProfileUpdateFormValues>({
    resolver: zodResolver(schema),
    defaultValues: serverValues,
  });

  // Newer server data (a save, a refetch, another tab) replaces the fields the user has not changed.
  useFollowServerValues(
    { getValues, reset, setValue },
    serverValues,
    normalizeProfileValue,
    mutation.isError ? undefined : mutation.variables,
  );

  // The PATCH carries only the fields that differ from the stored profile: absent means "leave
  // unchanged", and an empty string clears the phone number or the city.
  const onSubmit = handleSubmit((values) => {
    if (values.displayName === '' && serverValues.displayName !== '') {
      setError('displayName', { type: TRANSLATED_ERROR, message: t('profile.displayNameRequired') });
      return;
    }
    const body: UpdateProfileRequest = {};
    if (values.displayName !== serverValues.displayName) body.displayName = values.displayName;
    // C15: the phone counts as changed in its stored form. Only a changed one is checked, and it is
    // sent in that form; one stored before the rule never blocks saving the other fields.
    const phone = normalizePhoneNumber(values.phoneNumber);
    if (phone !== normalizePhoneNumber(serverValues.phoneNumber)) {
      if (!isValidPhoneNumber(values.phoneNumber)) {
        setError('phoneNumber', { type: TRANSLATED_ERROR, message: t('profile.phoneInvalid') });
        return;
      }
      body.phoneNumber = phone;
    }
    if (values.city !== serverValues.city) body.city = values.city;
    if (Object.keys(body).length === 0) return;
    mutation.mutate(body);
  });

  const phoneHintId = useId();
  const nameError = fieldErrorMessage(t, errors.displayName, {
    label: t('profile.displayName'),
    issues: {
      // A control character: the sentence the registration form shows for it (C22).
      custom: 'validation:field.invalid',
      too_small: 'validation:displayName.min',
      too_big: 'validation:displayName.max',
    },
  });
  const phoneError = fieldErrorMessage(t, errors.phoneNumber, {
    label: t('profile.phoneNumber'),
    issues: { too_big: 'validation:phoneNumber.max' },
  });
  const cityError = fieldErrorMessage(t, errors.city, { label: t('profile.city'), max: 100 });

  const profileBasics = [
    { label: t('profile.displayName'), complete: Boolean(profile.displayName?.trim()) },
    { label: t('profile.phoneNumber'), complete: Boolean(profile.phoneNumber?.trim()) },
    { label: t('profile.city'), complete: Boolean(profile.city?.trim()) },
  ];
  const completedBasics = profileBasics.filter((item) => item.complete).length;
  const missingBasics = profileBasics.filter((item) => !item.complete).map((item) => item.label);

  return (
    <form onSubmit={onSubmit}>
      <fieldset className="m-0 flex min-w-0 flex-col gap-md border-0 p-0">
        <div className="rounded-2xl bg-surface-container p-md">
          <p className="m-0 flex items-center gap-xs text-label-md font-semibold text-on-surface">
            <Icon name="task_alt" className="text-[1rem] leading-none text-primary" />
            {t('profile.basics', { done: completedBasics, total: profileBasics.length })}
          </p>
          <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
            {missingBasics.length > 0
              ? t('profile.missing', { items: missingBasics.join(', ') })
              : t('profile.basicsComplete')}
          </p>
        </div>
        <Input id="profile-display-name" label={t('profile.displayName')} error={nameError} {...register('displayName')} />
        <div className="flex flex-col gap-xs">
          <Input
            id="profile-phone-number"
            label={t('profile.phoneNumber')}
            type="tel"
            autoComplete="tel"
            error={phoneError}
            aria-describedby={phoneError ? `${phoneHintId} profile-phone-number-error` : phoneHintId}
            {...register('phoneNumber')}
          />
          <p id={phoneHintId} className="m-0 text-label-sm text-on-surface-variant">
            {t('profile.phoneHint')}
          </p>
        </div>
        <Input id="profile-city" label={t('profile.city')} error={cityError} {...register('city')} />
        {mutation.isError ? (
          <FriendlyApiErrorMessage error={mutation.error} fallback={t('profile.saveError')} />
        ) : null}
        {mutation.isSuccess && !isDirty ? (
          <p className="m-0 flex items-center gap-xs text-label-sm text-secondary">
            <Icon name="check_circle" className="text-[0.875rem] leading-none" />
            {t('actions.saved', { ns: 'common' })}
          </p>
        ) : null}
        {/* Not `disabled` without a change: that is also the state after a save, and the button has the focus. */}
        <Button type="submit" aria-disabled={!isDirty} busy={mutation.isPending} className="self-start">
          {mutation.isPending ? t('profile.saving') : t('profile.save')}
        </Button>
      </fieldset>
    </form>
  );
}
