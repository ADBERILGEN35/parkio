import { zodResolver } from '@hookform/resolvers/zod';
import type { ParkioLocale, SmartReturnSettings } from '@parkio/types';
import { Button, Icon, Input, SkeletonBlock, cn } from '@parkio/ui';
import {
  SMART_RETURN_LEAD_MINUTES_MAX,
  SMART_RETURN_LEAD_MINUTES_MIN,
  toSmartReturnTimeInput,
  type SmartReturnSettingsFormValues,
  type SmartReturnTodayFormValues,
} from '@parkio/validation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import i18n from 'i18next';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { PlaceSearch } from '@/components/map/PlaceSearch';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { focusTarget, isFocusLost } from '@/components/routeFocus';
import { INTL_LOCALE } from '@/i18n/config';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { meKeys } from '@/data/keys';
import { useMySmartReturnTodayQuery } from '@/data/hooks/useMeQueries';
import {
  useCancelSmartReturnTodayMutation,
  useSmartReturnLeftByCarMutation,
  useSmartReturnNotByCarMutation,
  useSmartReturnSettingsWaiting,
  useUpdateSmartReturnSettingsMutation,
} from '@/data/hooks/useSmartReturnMutations';
import { showError, showSuccess } from '@/lib/toast';
import { useLateFailure } from '@/lib/useLateFailure';
import { type GeocodeResult } from '@/lib/geocoding';
import {
  createSmartReturnSettingsSchema,
  createSmartReturnTodaySchema,
} from '@/lib/validation/smart-return-schemas';
import { focusWhenReady } from './focusWhenReady';

/** Benefits surfaced on the empty state so opting in reads as a feature, not a form. */
const BENEFITS = [
  { icon: 'schedule', key: 'smartReturn.benefits.check' },
  { icon: 'notifications_active', key: 'smartReturn.benefits.headsUp' },
  { icon: 'shield', key: 'smartReturn.benefits.private' },
] as const;

export interface SmartReturnCardProps {
  /** When opened via the notification deeplink, scroll to + focus today's plan. */
  autoFocusToday?: boolean;
}

/** After the check time, then pauses: the server job needs up to about a minute. Three asks at most. */
const RECHECK_DELAYS_MS = [30_000, 30_000, 60_000];

/**
 * An open card learns that today's check ran: shortly after the check time it asks the server a
 * bounded number of times, until the answer has the completed time (E2E-WC-28). A hidden tab does
 * not ask; the query refetches when the tab is shown again.
 */
function useRecheckAfterCheckTime(settings: SmartReturnSettings | undefined, refetch: () => unknown) {
  const refetchRef = useRef(refetch);
  useEffect(() => {
    refetchRef.current = refetch;
  });
  const expected = settings?.todayReturnCheckCompletedAt ? null : (settings?.todayExpectedReturnAt ?? null);
  const lead = settings?.reminderLeadMinutes ?? 0;
  useEffect(() => {
    if (!expected) return;
    const due = checkTimeOf(expected, lead).getTime() + RECHECK_DELAYS_MS[0]! - Date.now();
    // Opened well after the check: the page's own load already asked.
    if (due < -2 * 60_000) return;
    let tries = 0;
    const ask = () => {
      if (document.hidden) return;
      void refetchRef.current();
      tries += 1;
      if (tries < RECHECK_DELAYS_MS.length) timer = setTimeout(ask, RECHECK_DELAYS_MS[tries]);
    };
    let timer = setTimeout(ask, due > 0 ? due : RECHECK_DELAYS_MS[1]);
    return () => clearTimeout(timer);
  }, [expected, lead]);
}

const SMART_RETURN_HEADING_ID = 'smart-return-heading';
const DELETE_HOME_BUTTON_ID = 'smart-return-delete-home';

export function SmartReturnCard({ autoFocusToday = false }: SmartReturnCardProps) {
  const { t } = useTranslation('settings');
  const query = useMySmartReturnTodayQuery();
  useRecheckAfterCheckTime(query.data, query.refetch);

  return (
    <SettingsSectionCard
      title={t('smartReturn.title')}
      headingId={SMART_RETURN_HEADING_ID}
      icon="home_pin"
      description={t('smartReturn.description')}
    >
      {query.isPending ? (
        <SmartReturnSkeleton />
      ) : query.data === undefined ? (
        <SettingsLoadError onRetry={() => query.refetch()} retrying={query.isFetching} />
      ) : (
        <SmartReturnPanel settings={query.data} autoFocusToday={autoFocusToday} />
      )}
    </SettingsSectionCard>
  );
}

function SmartReturnPanel({
  settings,
  autoFocusToday,
}: {
  settings: SmartReturnSettings;
  autoFocusToday: boolean;
}) {
  const configured =
    settings.enabled && settings.homeLatitude !== null && settings.homeLongitude !== null;

  if (!configured) {
    return <SetupView settings={settings} />;
  }

  return (
    <div className="flex flex-col gap-lg">
      <TodayCard settings={settings} autoFocus={autoFocusToday} />
      <SettingsSection settings={settings} />
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Empty / setup state                                                        */
/* -------------------------------------------------------------------------- */

function SetupView({ settings }: { settings: SmartReturnSettings }) {
  const { t } = useTranslation('settings');
  const [setupOpen, setSetupOpen] = useState(false);
  const setupRef = useRef<HTMLDivElement>(null);
  const openSetup = () => {
    setSetupOpen(true);
    focusWhenReady(() => setupRef.current?.querySelector<HTMLElement>('input, button') ?? null, { onlyIfLost: true });
  };

  return (
    <div className="flex flex-col gap-lg">
      <div className="flex flex-col items-center gap-md rounded-2xl bg-surface-container-low/60 px-md py-lg text-center">
        <span className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/10">
          <Icon name="home_pin" className="text-[2.125rem] leading-none text-primary" />
        </span>
        <div>
          <h3 className="m-0 text-title-md text-on-surface">{t('smartReturn.setupHeadline')}</h3>
          <p className="m-0 mt-xs text-body-sm text-on-surface-variant">
            {t('smartReturn.setupDescription')}
          </p>
        </div>

        <ul className="m-0 flex w-full list-none flex-col gap-sm p-0 text-left">
          {BENEFITS.map((benefit) => (
            <li key={benefit.key} className="flex items-start gap-sm">
              <Icon name={benefit.icon} className="mt-[2px] text-[1.125rem] leading-none text-primary" />
              <span className="text-body-sm text-on-surface-variant">{t(benefit.key)}</span>
            </li>
          ))}
        </ul>

        {!setupOpen ? (
          <Button type="button" className="min-h-11 w-full sm:w-auto" onClick={openSetup}>
            <Icon name="add" className="text-[1.125rem] leading-none" />
            {t('smartReturn.enable')}
          </Button>
        ) : null}
      </div>

      {setupOpen ? (
        <div ref={setupRef} className="animate-fade-in-up">
          {/* A deleted home starts the form again without it. */}
          <SmartReturnSettingsForm
            key={String(settings.homeLatitude)}
            settings={settings}
            submitLabel={t('smartReturn.turnOn')}
          />
        </div>
      ) : null}
      <DeleteHomeControl settings={settings} />

      <PrivacyNote />
    </div>
  );
}

function PrivacyNote() {
  const { t } = useTranslation('settings');
  return (
    <div className="rounded-lg border border-outline-variant/40 bg-surface-container-low p-md">
      <p className="m-0 flex items-center gap-xs text-label-md font-semibold text-on-surface">
        <Icon name="shield" className="text-[1rem] leading-none text-primary" />
        {t('smartReturn.privateByDesign')}
      </p>
      <p className="m-0 mt-xs text-body-sm text-on-surface-variant">
        {t('smartReturn.privacyBody')}
      </p>
    </div>
  );
}

/** Says a failure of the card once the page was left: `failed` is one of the card's own sentences. */
function useLateSmartReturnFailure() {
  const { t } = useTranslation('settings');
  const tellLate = useLateFailure();
  return (failed: string) => (error: Error) =>
    tellLate(error, { about: t('smartReturn.title'), failed: t(failed), check: [meKeys.smartReturn()] });
}

/* -------------------------------------------------------------------------- */
/* Today's plan — the centre of the feature                                   */
/* -------------------------------------------------------------------------- */

type TodayMode = 'idle' | 'pickTime';

function TodayCard({ settings, autoFocus }: { settings: SmartReturnSettings; autoFocus: boolean }) {
  const { t } = useTranslation('settings');
  const sectionRef = useRef<HTMLElement>(null);
  const [mode, setMode] = useState<TodayMode>('idle');
  /** The pressed button goes with the view it changes: the keyboard goes on with the first control of the new one. */
  const show = (next: TodayMode) => {
    setMode(next);
    focusWhenReady(() => sectionRef.current?.querySelector<HTMLElement>('input, button') ?? null, { onlyIfLost: true });
  };
  const [highlight, setHighlight] = useState(false);

  const active =
    settings.todayStatus === 'LEFT_BY_CAR' || settings.todayStatus === 'RETURN_CHECK_IN_PROGRESS';

  const tellLate = useLateSmartReturnFailure();
  const planMutation = useSmartReturnLeftByCarMutation(tellLate('smartReturn.planSaveError'));
  const notByCar = useSmartReturnNotByCarMutation(tellLate('smartReturn.planUpdateError'));
  const cancel = useCancelSmartReturnTodayMutation(tellLate('smartReturn.cancelError'));

  const busy = planMutation.isPending || notByCar.isPending || cancel.isPending;
  const failure = planMutation.isError
    ? { error: planMutation.error, text: t('smartReturn.planSaveError') }
    : notByCar.isError
      ? { error: notByCar.error, text: t('smartReturn.planUpdateError') }
      : cancel.isError
        ? { error: cancel.error, text: t('smartReturn.cancelError') }
        : null;
  // The error shown is the latest action's: an earlier failure does not stay under a later result.
  const clearErrors = () => {
    planMutation.reset();
    notByCar.reset();
    cancel.reset();
  };

  // Arriving from the notification deeplink: scroll the card into view, focus the
  // first unanswered action, and pulse a brief highlight so the eye lands here.
  useEffect(() => {
    if (!autoFocus) return;
    if (typeof sectionRef.current?.scrollIntoView === 'function') {
      sectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    const focusTimer = setTimeout(() => {
      // Only while the focus is where the page's opening left it: someone may already be using the page.
      if (!isFocusLost() && !document.activeElement?.matches('.parkio-route-focus')) return;
      sectionRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    }, 350);
    setHighlight(true);
    const highlightTimer = setTimeout(() => setHighlight(false), 2200);
    return () => {
      clearTimeout(focusTimer);
      clearTimeout(highlightTimer);
    };
  }, [autoFocus]);

  return (
    <section
      ref={sectionRef}
      aria-label={t('smartReturn.todayAria')}
      className={cn(
        'flex flex-col gap-md rounded-2xl border p-md transition-shadow duration-std',
        highlight ? 'animate-pulse-glow border-primary/60' : 'border-outline-variant/40',
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-sm">
        <h3 className="m-0 text-title-md text-on-surface">{t('smartReturn.today')}</h3>
        <TodayStatusBadge settings={settings} />
      </div>

      {mode === 'pickTime' ? (
        <TimePicker
          settings={settings}
          pending={planMutation.isPending}
          onCancel={() => show('idle')}
          onSave={(returnTime) => {
            const expectedReturnAt = todayAt(returnTime);
            if (!expectedReturnAt || expectedReturnAt.getTime() <= Date.now()) {
              showError(t('smartReturn.pickLaterTime'));
              return;
            }
            clearErrors();
            planMutation.mutate(
              { expectedReturnAt: expectedReturnAt.toISOString() },
              {
                onSuccess: () => {
                  show('idle');
                  showSuccess(t('smartReturn.planSetToast'));
                },
              },
            );
          }}
        />
      ) : active ? (
        <ActivePlan
          settings={settings}
          busy={busy}
          onEdit={() => show('pickTime')}
          onCancel={() => {
            clearErrors();
            cancel.mutate(undefined, {
              onSuccess: () => {
                show('idle');
                showSuccess(t('smartReturn.cancelledToast'));
              },
            });
          }}
        />
      ) : settings.todayStatus === 'NOT_BY_CAR' ? (
        <NotDrivingState busy={busy} onChangedMind={() => show('pickTime')} />
      ) : (
        <DrivingPrompt
          cancelled={settings.todayStatus === 'CANCELLED'}
          busy={busy}
          onYes={() => show('pickTime')}
          onNo={() => {
            clearErrors();
            notByCar.mutate(undefined, {
              onSuccess: () => {
                show('idle');
                showSuccess(t('smartReturn.noPlanToast'));
              },
            });
          }}
        />
      )}

      {failure ? <FriendlyApiErrorMessage error={failure.error} fallback={failure.text} /> : null}
    </section>
  );
}

function DrivingPrompt({
  cancelled,
  busy,
  onYes,
  onNo,
}: {
  cancelled: boolean;
  busy: boolean;
  onYes: () => void;
  onNo: () => void;
}) {
  const { t } = useTranslation('settings');
  return (
    <div className="flex flex-col gap-sm">
      {cancelled ? (
        <p className="m-0 text-label-sm text-on-surface-variant">
          {t('smartReturn.cancelledPrompt')}
        </p>
      ) : null}
      <p className="m-0 text-body-md text-on-surface">{t('smartReturn.drivingQuestion')}</p>
      <div className="grid grid-cols-1 gap-sm sm:grid-cols-2">
        <Button type="button" disabled={busy} className="min-h-11 w-full" onClick={onYes}>
          <Icon name="directions_car" className="text-[1.125rem] leading-none" />
          {t('smartReturn.yesDriving')}
        </Button>
        <Button variant="secondary" type="button" busy={busy} className="min-h-11 w-full" onClick={onNo}>
          {t('smartReturn.notByCar')}
        </Button>
      </div>
    </div>
  );
}

function TimePicker({
  settings,
  pending,
  onSave,
  onCancel,
}: {
  settings: SmartReturnSettings;
  pending: boolean;
  onSave: (returnTime: string) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation('settings');
  const schema = useMemo(() => createSmartReturnTodaySchema(t), [t]);
  const {
    register,
    handleSubmit,
    watch,
    formState: { errors },
  } = useForm<SmartReturnTodayFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { returnTime: returnTimeValue(settings) },
  });

  const previewCheck = formatCheckFromTime(watch('returnTime'), settings.reminderLeadMinutes);

  return (
    <form onSubmit={handleSubmit((values) => onSave(values.returnTime))} className="flex flex-col gap-sm animate-fade-in-up">
      <Input
        label={t('smartReturn.expectedReturnTime')}
        type="time"
        readOnly={pending}
        error={errors.returnTime?.message}
        className="min-h-11 text-title-md"
        {...register('returnTime')}
      />
      {previewCheck ? (
        <p className="m-0 flex items-center gap-xs text-label-sm text-on-surface-variant">
          <Icon name="schedule" className="text-[1rem] leading-none text-primary" />
          {t('smartReturn.checkAround', { time: previewCheck })}
        </p>
      ) : null}
      <div className="flex flex-col gap-sm sm:flex-row">
        <Button type="submit" busy={pending} className="min-h-11 w-full sm:w-auto">
          {pending ? t('smartReturn.saving') : t('smartReturn.saveTodayPlan')}
        </Button>
        {onCancel ? (
          <Button type="button" variant="ghost" disabled={pending} className="min-h-11 w-full sm:w-auto" onClick={onCancel}>
            {t('smartReturn.cancel')}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** The server's `return-check-max-late`: a check whose turn comes later after the planned return ends without looking. */
const LATEST_CHECK_MS = 60 * 60 * 1000;

function endedWithoutLooking(settings: SmartReturnSettings): boolean {
  const { todayReturnCheckCompletedAt: endedAt, todayExpectedReturnAt: returnAt } = settings;
  if (!endedAt || !returnAt || settings.todayNotificationSentAt) return false;
  return Date.parse(endedAt) > Date.parse(returnAt) + LATEST_CHECK_MS;
}

function ActivePlan({
  settings,
  busy,
  onEdit,
  onCancel,
}: {
  settings: SmartReturnSettings;
  busy: boolean;
  onEdit: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation('settings');
  const returnAt = settings.todayExpectedReturnAt ? formatClock(settings.todayExpectedReturnAt) : null;
  // Once the server ran today's check, the card says so instead of promising a check (E2E-WC-28).
  const checkedAt = settings.todayReturnCheckCompletedAt;
  const checkAt = checkedAt
    ? formatClock(checkedAt)
    : settings.todayExpectedReturnAt
      ? formatCheckTime(settings.todayExpectedReturnAt, settings.reminderLeadMinutes)
      : null;
  const sentAt = settings.todayNotificationSentAt;
  const notLooked = endedWithoutLooking(settings);

  return (
    <div className="flex flex-col gap-md animate-fade-in-up">
      <div className="rounded-xl bg-primary/5 p-md">
        <p className="m-0 flex items-center gap-xs text-label-md font-semibold text-primary">
          <Icon name={notLooked ? 'info' : 'check_circle'} className="text-[1.125rem] leading-none" />
          {t(
            notLooked
              ? 'smartReturn.notCheckedHeadline'
              : checkedAt
                ? 'smartReturn.checkedHeadline'
                : 'smartReturn.activeHeadline',
          )}
        </p>
        <dl className="m-0 mt-sm grid grid-cols-2 gap-sm tight:grid-cols-1">
          <div>
            <dt className="m-0 text-label-sm text-on-surface-variant">{t('smartReturn.returningAround')}</dt>
            <dd className="m-0 text-title-md text-on-surface">{returnAt ?? '—'}</dd>
          </div>
          {notLooked ? null : (
            <div>
              <dt className="m-0 text-label-sm text-on-surface-variant">
                {checkedAt ? t('smartReturn.checkedAt') : t('smartReturn.wellCheckAround')}
              </dt>
              <dd className="m-0 text-title-md text-on-surface">{checkAt ?? '—'}</dd>
            </div>
          )}
        </dl>
        {checkedAt && !notLooked ? (
          <p className="m-0 mt-sm text-label-sm text-on-surface-variant">
            {sentAt
              ? t('smartReturn.notificationSentAt', { time: formatClock(sentAt) })
              : t('smartReturn.noSpotFound')}
          </p>
        ) : null}
      </div>
      <div className="flex flex-col gap-sm sm:flex-row">
        <Button type="button" variant="secondary" disabled={busy} className="min-h-11 w-full sm:w-auto" onClick={onEdit}>
          <Icon name="edit" className="text-[1rem] leading-none" />
          {t('smartReturn.edit')}
        </Button>
        <Button type="button" variant="ghost" busy={busy} className="min-h-11 w-full sm:w-auto" onClick={onCancel}>
          {t('smartReturn.cancel')}
        </Button>
      </div>
    </div>
  );
}

function NotDrivingState({ busy, onChangedMind }: { busy: boolean; onChangedMind: () => void }) {
  const { t } = useTranslation('settings');
  return (
    <div className="flex flex-col gap-sm animate-fade-in-up">
      <p className="m-0 flex items-center gap-xs text-body-md text-on-surface-variant">
        <Icon name="do_not_disturb_on" className="text-[1.125rem] leading-none" />
        {t('smartReturn.noScheduled')}
      </p>
      <Button type="button" variant="ghost" disabled={busy} className="min-h-11 w-full self-start sm:w-auto" onClick={onChangedMind}>
        {t('smartReturn.drivingAfterAll')}
      </Button>
    </div>
  );
}

function TodayStatusBadge({ settings }: { settings: SmartReturnSettings }) {
  const { t } = useTranslation('settings');
  const { labelKey, tone, icon } = endedWithoutLooking(settings)
    ? { labelKey: 'smartReturn.status.notChecked', tone: 'bg-on-surface-variant/10 text-on-surface-variant', icon: 'info' }
    : settings.todayReturnCheckCompletedAt
      ? { labelKey: 'smartReturn.status.checked', tone: 'bg-on-surface-variant/10 text-on-surface-variant', icon: 'task_alt' }
      : todayBadge(settings.todayStatus);
  return (
    <span
      className={cn(
        'inline-flex items-center gap-xs rounded-full px-sm py-xs text-label-sm font-semibold',
        tone,
      )}
    >
      <Icon name={icon} className="text-[0.875rem] leading-none" />
      {t(labelKey)}
    </span>
  );
}

function todayBadge(status: SmartReturnSettings['todayStatus']): {
  labelKey: string;
  tone: string;
  icon: string;
} {
  switch (status) {
    case 'LEFT_BY_CAR':
      return { labelKey: 'smartReturn.status.active', tone: 'bg-primary/10 text-primary', icon: 'directions_car' };
    case 'RETURN_CHECK_IN_PROGRESS':
      return { labelKey: 'smartReturn.status.checking', tone: 'bg-primary/10 text-primary', icon: 'sync' };
    case 'NOT_BY_CAR':
      return { labelKey: 'smartReturn.status.notToday', tone: 'bg-on-surface-variant/10 text-on-surface-variant', icon: 'do_not_disturb_on' };
    case 'CANCELLED':
      return { labelKey: 'smartReturn.status.cancelled', tone: 'bg-on-surface-variant/10 text-on-surface-variant', icon: 'cancel' };
    default:
      return { labelKey: 'smartReturn.status.notSet', tone: 'bg-on-surface-variant/10 text-on-surface-variant', icon: 'help' };
  }
}

/* -------------------------------------------------------------------------- */
/* Settings — secondary, collapsed by default                                 */
/* -------------------------------------------------------------------------- */

function SettingsSection({ settings }: { settings: SmartReturnSettings }) {
  const { t } = useTranslation('settings');
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-2xl border border-outline-variant/40">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex min-h-11 w-full items-center justify-between gap-sm rounded-2xl px-md py-sm text-left focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <span className="flex items-center gap-sm text-label-md font-semibold text-on-surface">
          <Icon name="tune" className="text-[1.125rem] leading-none text-primary" />
          {t('smartReturn.settingsToggle')}
        </span>
        <Icon
          name="expand_more"
          className={cn('text-[1.25rem] leading-none text-on-surface-variant transition-transform duration-std', open && 'rotate-180')}
        />
      </button>
      {open ? (
        <div className="border-t border-outline-variant/30 p-md animate-fade-in-up">
          <SmartReturnSettingsForm settings={settings} submitLabel={t('smartReturn.saveChanges')} allowTurnOff />
        </div>
      ) : null}
    </div>
  );
}

function SmartReturnSettingsForm({
  settings,
  submitLabel,
  allowTurnOff = false,
}: {
  settings: SmartReturnSettings;
  submitLabel: string;
  allowTurnOff?: boolean;
}) {
  const { t } = useTranslation('settings');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const mutation = useUpdateSmartReturnSettingsMutation(useLateSmartReturnFailure()('smartReturn.saveError'));
  const waiting = useSmartReturnSettingsWaiting();
  const schema = useMemo(() => createSmartReturnSettingsSchema(t), [t]);

  const {
    register,
    handleSubmit,
    setValue,
    watch,
    formState: { errors },
  } = useForm<SmartReturnSettingsFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      enabled: true,
      homeLatitude: settings.homeLatitude,
      homeLongitude: settings.homeLongitude,
      homeLabel: settings.homeLabel ?? '',
      // user-service sends "HH:mm:ss"; the time input and the schema use "HH:mm" (#675).
      defaultReturnTime: toSmartReturnTimeInput(settings.defaultReturnTime) ?? '18:30',
      reminderLeadMinutes: settings.reminderLeadMinutes,
    },
  });

  const homeLabel = watch('homeLabel');
  const homeLatitude = watch('homeLatitude');
  const homeLongitude = watch('homeLongitude');
  const hasHome = homeLatitude !== null && homeLongitude !== null;
  // A pick only fills the form; it is stored with the button below.
  const homeStored = homeLatitude === settings.homeLatitude && homeLongitude === settings.homeLongitude;

  const onSelectPlace = (place: GeocodeResult) => {
    setValue('homeLatitude', place.lat, { shouldDirty: true, shouldValidate: true });
    setValue('homeLongitude', place.lng, { shouldDirty: true, shouldValidate: true });
    setValue('homeLabel', place.secondary || place.primary, { shouldDirty: true, shouldValidate: true });
  };

  const saveCallbacks = {
    onSuccess: () => {
      showSuccess(t('smartReturn.savedToast'));
      // Turned on or off, the whole view goes with the pressed button: the keyboard goes on from the card's top.
      focusWhenReady(() => document.getElementById(SMART_RETURN_HEADING_ID), { onlyIfLost: true });
    },
  };

  const onSubmit = handleSubmit(
    (values) => {
      mutation.mutate(
        {
          enabled: true,
          homeLatitude: values.homeLatitude,
          homeLongitude: values.homeLongitude,
          homeLabel: values.homeLabel || null,
          defaultReturnTime: values.defaultReturnTime,
          reminderLeadMinutes: values.reminderLeadMinutes,
        },
        saveCallbacks,
      );
    },
    (invalid) => {
      // The field and its error show only while the part is open. The form focuses the first wrong
      // field right after this, so it has to be on the page by then.
      if (invalid.reminderLeadMinutes) flushSync(() => setAdvancedOpen(true));
    },
  );

  const turnOff = () => mutation.mutate({ enabled: false }, saveCallbacks);

  return (
    // A fieldset is as wide as its longest line unless it is told otherwise.
    <fieldset className="m-0 flex min-w-0 flex-col gap-md border-0 p-0">
      <HomeLocationField
        hasHome={hasHome}
        stored={homeStored}
        label={homeLabel}
        error={errors.homeLatitude?.message}
        onSelect={onSelectPlace}
      />

      <Input
        label={t('smartReturn.usualHomeTime')}
        type="time"
        className="min-h-11"
        error={errors.defaultReturnTime?.message}
        {...register('defaultReturnTime')}
      />

      <button
        type="button"
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen((value) => !value)}
        className="inline-flex min-h-11 items-center gap-xs self-start text-label-sm font-semibold text-on-surface-variant focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <Icon name="expand_more" className={cn('text-[1.125rem] leading-none transition-transform duration-std', advancedOpen && 'rotate-180')} />
        {t('smartReturn.advanced')}
      </button>
      {advancedOpen ? (
        <Input
          label={t('smartReturn.leadMinutes')}
          type="number"
          min={SMART_RETURN_LEAD_MINUTES_MIN}
          max={SMART_RETURN_LEAD_MINUTES_MAX}
          inputMode="numeric"
          className="min-h-11"
          error={errors.reminderLeadMinutes?.message}
          {...register('reminderLeadMinutes')}
        />
      ) : null}

      {mutation.isError ? (
        <FriendlyApiErrorMessage error={mutation.error} fallback={t('smartReturn.saveError')} />
      ) : null}

      <div className="flex flex-col gap-sm sm:flex-row">
        <Button type="button" onClick={onSubmit} busy={waiting} className="min-h-11 w-full sm:w-auto">
          {mutation.isPending ? t('smartReturn.saving') : submitLabel}
        </Button>
        {allowTurnOff ? (
          <Button type="button" variant="ghost" onClick={turnOff} busy={waiting} className="min-h-11 w-full sm:w-auto">
            {t('smartReturn.turnOff')}
          </Button>
        ) : null}
        {allowTurnOff ? <DeleteHomeControl settings={settings} /> : null}
      </div>
    </fieldset>
  );
}

/**
 * The one control that deletes the stored home (USER-05), offered only when the server has one.
 * "Turn off" keeps the home; whether it should also forget it is open for the owner.
 */
function DeleteHomeControl({ settings }: { settings: SmartReturnSettings }) {
  const { t } = useTranslation('settings');
  const mutation = useUpdateSmartReturnSettingsMutation();
  const waiting = useSmartReturnSettingsWaiting();
  const { isStillSignedIn } = useSignedInAccount();
  const [confirming, setConfirming] = useState(false);
  if (settings.homeLatitude === null || settings.homeLongitude === null) return null;

  const deleteHome = () => {
    setConfirming(false);
    // The dialog gives the focus back to the button, but the answer can bring the card's other view, which has its own.
    const refocus = () =>
      focusWhenReady(() => document.getElementById(DELETE_HOME_BUTTON_ID), { onlyIfLost: true });
    // mutateAsync settles even when this control has unmounted (the settings view closes on success), and
    // when another account has signed in, which this is not to be told to.
    mutation.mutateAsync({ enabled: false, clearHome: true }).then(
      (next) => {
        if (!isStillSignedIn()) return;
        // A user-service older than clearHome answers 200 and keeps the home: that is no deletion.
        // The card may re-render in another view, so focus is placed by id, not by element.
        if (next.homeLatitude !== null || next.homeLongitude !== null) {
          showError(t('smartReturn.deleteHomeFailed'));
          refocus();
          return;
        }
        showSuccess(t('smartReturn.homeDeleted'));
        // The button is gone: give focus to the card's heading instead of the page body.
        const heading = document.getElementById(SMART_RETURN_HEADING_ID);
        if (heading) focusTarget(heading);
      },
      () => {
        if (!isStillSignedIn()) return;
        showError(t('smartReturn.saveError'));
        refocus();
      },
    );
  };

  return (
    <>
      <Button
        id={DELETE_HOME_BUTTON_ID}
        type="button"
        variant="ghost"
        onClick={() => setConfirming(true)}
        busy={waiting}
        className="min-h-11 w-full text-error sm:w-auto"
      >
        {t('smartReturn.deleteHome')}
      </Button>
      <ConfirmDialog
        open={confirming}
        title={t('smartReturn.deleteHomeTitle')}
        description={t('smartReturn.deleteHomeBody')}
        cancelLabel={t('common:actions.cancel')}
        confirmLabel={t('smartReturn.deleteHomeConfirm')}
        onCancel={() => setConfirming(false)}
        onConfirm={deleteHome}
      />
    </>
  );
}

function HomeLocationField({
  hasHome,
  stored,
  label,
  error,
  onSelect,
}: {
  hasHome: boolean;
  /** Whether the home shown is the one the server has. */
  stored: boolean;
  label: string;
  error?: string;
  onSelect: (place: GeocodeResult) => void;
}) {
  const { t } = useTranslation('settings');
  const [editing, setEditing] = useState(!hasHome);
  const fieldRef = useRef<HTMLDivElement>(null);
  /** The search and "Change" take each other's place: the keyboard goes along. */
  const showSearch = (search: boolean) => {
    setEditing(search);
    focusWhenReady(() => fieldRef.current?.querySelector<HTMLElement>('input, button') ?? null, { onlyIfLost: true });
  };

  // Collapse back to the chip whenever a home becomes set (e.g. after a pick).
  useEffect(() => {
    if (hasHome) setEditing(false);
  }, [hasHome]);

  if (hasHome && !editing) {
    return (
      <div ref={fieldRef} className="flex flex-col gap-xs">
        <span className="text-label-sm font-medium text-on-surface-variant">{t('smartReturn.homeArea')}</span>
        <div className="flex items-center gap-sm tight:flex-wrap rounded-xl border border-outline-variant/40 bg-surface p-sm">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary/10 tight:hidden">
            <Icon name="home" className="text-[1.125rem] leading-none text-primary" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate tight:whitespace-normal text-body-md font-medium text-on-surface">{label || t('smartReturn.savedArea')}</span>
            {stored ? (
              <span className="flex items-center gap-xs text-label-sm text-secondary">
                <Icon name="check" className="text-[0.875rem] leading-none" />
                {t('smartReturn.saved')}
              </span>
            ) : (
              <span className="block text-label-sm text-on-surface-variant">{t('smartReturn.notSaved')}</span>
            )}
          </span>
          <button
            type="button"
            onClick={() => showSearch(true)}
            className="flex min-h-11 items-center rounded-full px-sm text-label-sm font-semibold text-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
            {t('smartReturn.change')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div ref={fieldRef} className="flex flex-col gap-xs">
      <PlaceSearch
        label={t('smartReturn.homeArea')}
        placeholder={t('smartReturn.homeSearchPlaceholder')}
        onSelect={(place) => {
          onSelect(place);
          showSearch(false);
        }}
      />
      {error ? (
        <span role="alert" className="text-label-sm text-error">
          {error}
        </span>
      ) : null}
      {hasHome ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          onClick={() => showSearch(false)}
        >
          {t('smartReturn.cancel')}
        </Button>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Loading + error states                                                     */
/* -------------------------------------------------------------------------- */

function SmartReturnSkeleton() {
  const { t } = useTranslation('settings');
  return (
    <div className="flex flex-col gap-lg" role="status" aria-label={t('smartReturn.loadingAria')}>
      <span className="sr-only">{t('smartReturn.loading')}</span>
      <div className="flex flex-col gap-md rounded-2xl border border-outline-variant/30 p-md">
        <div className="flex items-center justify-between">
          <SkeletonBlock className="h-5 w-20" rounded="full" />
          <SkeletonBlock className="h-6 w-16" rounded="full" />
        </div>
        <SkeletonBlock className="h-4 w-44" rounded="full" />
        <div className="grid grid-cols-2 gap-sm">
          <SkeletonBlock className="h-11 w-full" rounded="full" />
          <SkeletonBlock className="h-11 w-full" rounded="full" />
        </div>
      </div>
      <SkeletonBlock className="h-12 w-full" rounded="lg" />
    </div>
  );
}

function SettingsLoadError({ onRetry, retrying }: { onRetry: () => void; retrying: boolean }) {
  const { t } = useTranslation('settings');
  return (
    <div className="flex flex-col items-center gap-md rounded-2xl bg-surface-container-low/60 px-md py-lg text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-error/10">
        <Icon name="cloud_off" className="text-[1.75rem] leading-none text-error" />
      </span>
      <div>
        <h3 className="m-0 text-title-md text-on-surface">{t('smartReturn.loadErrorTitle')}</h3>
        <p className="m-0 mt-xs text-body-sm text-on-surface-variant">{t('smartReturn.loadErrorBody')}</p>
      </div>
      <Button type="button" onClick={onRetry} busy={retrying} className="min-h-11 w-full sm:w-auto">
        <Icon name="refresh" className="text-[1.125rem] leading-none" />
        {retrying ? t('smartReturn.retrying') : t('smartReturn.tryAgain')}
      </Button>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Time helpers                                                               */
/* -------------------------------------------------------------------------- */

function returnTimeValue(settings: SmartReturnSettings): string {
  if (settings.todayExpectedReturnAt) {
    return toTimeInputValue(new Date(settings.todayExpectedReturnAt));
  }
  return toSmartReturnTimeInput(settings.defaultReturnTime) ?? '18:30';
}

/** A clock time in the app language, not the browser's: every clock text on the card uses it. */
function formatClockTime(date: Date): string {
  return date.toLocaleTimeString(INTL_LOCALE[i18n.language as ParkioLocale] ?? INTL_LOCALE.tr, {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatClock(iso: string): string {
  return formatClockTime(new Date(iso));
}

/** When the server checks today's plan: the return time minus the reminder lead. */
function checkTimeOf(expectedReturnAt: string, leadMinutes: number): Date {
  return new Date(Date.parse(expectedReturnAt) - leadMinutes * 60_000);
}

function formatCheckTime(expectedReturnAt: string, leadMinutes: number): string {
  return formatClockTime(checkTimeOf(expectedReturnAt, leadMinutes));
}

/** Live preview of the check time from an HH:mm picker value (today, local). */
function formatCheckFromTime(time: string | undefined, leadMinutes: number): string | null {
  const at = time ? todayAt(time) : null;
  if (!at) return null;
  at.setMinutes(at.getMinutes() - leadMinutes);
  return formatClockTime(at);
}

function toTimeInputValue(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function todayAt(time: string): Date | null {
  const [hh, mm] = time.split(':').map(Number);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) return null;
  const date = new Date();
  date.setHours(hh, mm, 0, 0);
  return date;
}
