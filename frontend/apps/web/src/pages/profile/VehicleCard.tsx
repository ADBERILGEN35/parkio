import { zodResolver } from '@hookform/resolvers/zod';
import { VEHICLE_TYPES, type VehicleType, type VehicleProfile } from '@parkio/types';
import { Button, Icon, Input, LoadingState, SoftBadge, cn } from '@parkio/ui';
import {
  canonicalPlate,
  isValidPlate,
  vehicleUpsertSchema,
  type VehicleUpsertFormValues,
} from '@parkio/validation';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useMemo } from 'react';
import { useForm, type UseFormRegisterReturn } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useAccountMutation } from '@/data/hooks/useAccountMutation';
import { useMyVehicleQuery } from '@/data/hooks/useMeQueries';
import { meKeys } from '@/data/keys';
import { enumLabel, vehicleFitCaption } from '@/lib/format';
import { TRANSLATED_ERROR, fieldErrorMessage } from '@/lib/fieldErrorMessage';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
import { useFollowServerValues } from './useFollowServerValues';

const VEHICLE_ICONS: Record<VehicleType, string> = {
  MOTORCYCLE: 'two_wheeler',
  SMALL_CAR: 'directions_car',
  SEDAN: 'directions_car',
  SUV: 'directions_car',
  VAN: 'airport_shuttle',
  TRUCK: 'local_shipping',
};

export function VehicleCard() {
  const { t } = useTranslation('settings');
  const query = useMyVehicleQuery();

  return (
    <SettingsSectionCard
      title={t('vehicle.title')}
      icon="directions_car"
      description={t('vehicle.description')}
    >
      {query.isPending ? (
        <LoadingState label={t('common:actions.loading')} />
      ) : query.data === undefined ? (
        <FriendlyApiErrorMessage error={query.error} onRetry={query.refetch} retrying={query.isFetching} />
      ) : (
        <VehicleForm vehicle={query.data} />
      )}
    </SettingsSectionCard>
  );
}

/** What user-service stores: the plate upper-cased without spaces, - and . (C15), text trimmed. */
function normalizeVehicleValue(key: string, value: unknown): unknown {
  if (typeof value !== 'string') return value;
  return key === 'plate' ? canonicalPlate(value) : value.trim();
}

function VehicleForm({ vehicle }: { vehicle: VehicleProfile }) {
  const { usersApi } = useParkioSdk();
  const { t } = useTranslation(['settings', 'common']);
  const queryClient = useQueryClient();
  const onPage = useOnPage();
  const mutation = useAccountMutation(meKeys.vehicle(), {
    mutationFn: usersApi.upsertMyVehicle,
    onSuccess: (vehicle) => {
      queryClient.setQueryData(meKeys.vehicle(), vehicle);
      showSuccess(t('vehicle.savedToast'));
    },
    onError: () => {
      if (!onPage.current) showError(t('vehicle.saveError'));
    },
  });

  const serverValues = useMemo<VehicleUpsertFormValues>(
    () => ({ vehicleType: vehicle.vehicleType ?? '', plate: vehicle.plate ?? '' }),
    [vehicle.vehicleType, vehicle.plate],
  );
  const {
    register,
    handleSubmit,
    watch,
    reset,
    getValues,
    setValue,
    setError,
    formState: { errors, isDirty },
  } = useForm<VehicleUpsertFormValues>({
    resolver: zodResolver(vehicleUpsertSchema),
    defaultValues: serverValues,
  });

  // Newer server data (a save, a refetch, another tab) replaces the fields the user has not changed.
  useFollowServerValues(
    { getValues, reset, setValue },
    serverValues,
    normalizeVehicleValue,
    mutation.isError ? undefined : mutation.variables,
  );
  const typeLabelId = useId();
  const plateHintId = useId();
  const typeErrorId = useId();
  const plateError = fieldErrorMessage(t, errors.plate, { label: t('vehicle.plate'), max: 16 });

  const hasVehicle = vehicle.vehicleType !== null || vehicle.plate !== null;
  const selectedType = watch('vehicleType');
  const truckNoteId = useId();

  // PUT replaces the whole vehicle profile; empty fields clear the stored value. C15: only a changed
  // plate is checked, and it is sent in its stored form; an unchanged one goes back as stored, so a
  // plate saved before the rule never blocks changing the type.
  const onSubmit = handleSubmit((values) => {
    const plateChanged = canonicalPlate(values.plate) !== canonicalPlate(serverValues.plate);
    if (plateChanged && !isValidPlate(values.plate)) {
      setError('plate', { type: TRANSLATED_ERROR, message: t('vehicle.plateInvalid') });
      return;
    }
    mutation.mutate({
      vehicleType: values.vehicleType || null,
      plate: plateChanged ? canonicalPlate(values.plate) || null : vehicle.plate,
    });
  });

  return (
    <form onSubmit={onSubmit}>
      <fieldset className="m-0 flex flex-col gap-md border-0 p-0">
        {!hasVehicle ? (
          <div className="flex items-start gap-sm rounded-xl bg-surface-container-low p-md">
            <Icon name="directions_car" className="text-[1.25rem] leading-none text-primary" />
            <p className="m-0 text-body-md text-on-surface-variant">{t('vehicle.empty')}</p>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-sm">
            <span className="text-label-sm font-medium text-on-surface-variant">
              {t('vehicle.current')}
            </span>
            <SoftBadge tone="primary" icon="directions_car">
              {vehicle.vehicleType ? enumLabel(vehicle.vehicleType, t) : t('vehicle.noType')}
            </SoftBadge>
            {vehicle.plate ? (
              <span className="rounded bg-surface-container-low px-sm py-xs font-mono text-label-sm text-on-surface">
                {vehicle.plate}
              </span>
            ) : null}
          </div>
        )}

        <div className="flex flex-col gap-xs">
          <span id={typeLabelId} className="text-label-md font-semibold text-on-surface">
            {t('vehicle.type')}
          </span>
          <div
            role="radiogroup"
            aria-labelledby={typeLabelId}
            aria-describedby={errors.vehicleType ? typeErrorId : undefined}
            aria-invalid={errors.vehicleType ? true : undefined}
            className="grid grid-cols-2 gap-sm tight:grid-cols-1 sm:grid-cols-3">
            {VEHICLE_TYPES.map((type) => (
              <VehicleOption
                key={type}
                value={type}
                icon={VEHICLE_ICONS[type]}
                label={enumLabel(type, t)}
                // #811: the share form's name for the same size ("Hatchback" under "Small car").
                description={vehicleFitCaption(type, t)}
                selected={selectedType === type}
                describedBy={type === 'TRUCK' && selectedType === 'TRUCK' ? truckNoteId : undefined}
                registration={register('vehicleType')}
              />
            ))}
            <VehicleOption
              value=""
              icon="block"
              label={t('vehicle.none')}
              selected={!selectedType}
              registration={register('vehicleType')}
            />
          </div>
          {/* Always mounted so screen readers announce the note when Truck is picked (#811). */}
          <div id={truckNoteId} aria-live="polite">
            {selectedType === 'TRUCK' ? (
              <p className="m-0 flex items-start gap-xs text-label-sm text-on-surface-variant">
                <Icon name="info" className="text-[1rem] leading-none" />
                {t('vehicle.truckNote')}
              </p>
            ) : null}
          </div>
          {errors.vehicleType ? (
            <span id={typeErrorId} role="alert" className="text-label-sm text-error">
              {fieldErrorMessage(t, errors.vehicleType, { label: t('vehicle.type') })}
            </span>
          ) : null}
        </div>

        <div className="flex flex-col gap-xs">
          <Input
            id="vehicle-plate"
            label={t('vehicle.platePrivate')}
            error={plateError}
            autoCapitalize="characters"
            aria-describedby={plateError ? `${plateHintId} vehicle-plate-error` : plateHintId}
            {...register('plate')}
          />
          <p id={plateHintId} className="m-0 text-label-sm text-on-surface-variant">
            {t('vehicle.plateHint')}
          </p>
        </div>

        {mutation.isError ? (
          <FriendlyApiErrorMessage error={mutation.error} fallback={t('vehicle.saveError')} />
        ) : null}
        {mutation.isSuccess && !isDirty ? (
          <p className="m-0 flex items-center gap-xs text-label-sm text-secondary">
            <Icon name="check_circle" className="text-[0.875rem] leading-none" />
            {t('vehicle.savedInline')}
          </p>
        ) : null}
        <Button type="submit" busy={mutation.isPending} className="self-start">
          {mutation.isPending ? t('vehicle.saving') : t('vehicle.save')}
        </Button>
      </fieldset>
    </form>
  );
}

function VehicleOption({
  value,
  icon,
  label,
  description,
  selected,
  describedBy,
  registration,
}: {
  value: string;
  icon: string;
  label: string;
  description?: string;
  selected: boolean;
  describedBy?: string;
  registration: UseFormRegisterReturn;
}) {
  return (
    <label className="cursor-pointer">
      <input
        type="radio"
        value={value}
        className="peer sr-only"
        aria-describedby={describedBy}
        {...registration}
      />
      <span
        className={cn(
          'flex h-full items-center gap-sm rounded-xl border bg-surface p-md text-body-md font-semibold transition-colors duration-std',
          'hover:border-primary/40 peer-focus-visible:ring-2 peer-focus-visible:ring-primary',
          selected
            ? 'border-primary bg-primary-fixed text-on-primary-fixed'
            : 'border-outline-variant text-on-surface-variant',
        )}
      >
        <Icon name={icon} className="text-[1.125rem] leading-none" />
        {description ? (
          // On a 320 px phone "Hatchback" is a few px wider than its box: it runs over instead of breaking.
          <span className="flex min-w-0 flex-col [overflow-wrap:normal]">
            {label}
            <span className="text-label-sm font-normal">{description}</span>
          </span>
        ) : (
          label
        )}
      </span>
    </label>
  );
}
