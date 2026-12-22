import { zodResolver } from '@hookform/resolvers/zod';
import { isParkioApiError } from '@parkio/api-client';
import type { ModerationAppeal } from '@parkio/types';
import { Button, Icon, Input, LoadingState, SoftBadge } from '@parkio/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { ErrorMessage } from '@/components/ErrorMessage';
import { FriendlyApiErrorMessage } from '@/components/FriendlyApiErrorMessage';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { describeLocalizedApiError } from '@/i18n/map-api-error';
import { enumLabel } from '@/lib/format';
import { createLoginSchema } from '@/lib/validation/localized-schemas';
import { AppealForm } from './AppealForm';
import { DecisionsAboutMe } from './DecisionsAboutMe';
import { APPEAL_STATUS_TONE } from './decisionLabels';
import { detachedError } from './detachedError';
import {
  appealSessionRefusal,
  useAppealDecisions,
  useAppealSession,
  type AppealSessionControls,
  type OpenAppealSession,
} from './useAppealSession';

export interface SuspendedAppealProps {
  /** Leaves the suspended page for sign-in: signs this tab out. */
  readonly onSignIn: () => void;
}

/**
 * The suspended account's way to the decision and its appeal: the password opens a short appeal
 * session, which lists the decisions about the account and files the appeal. Loaded with its own file
 * when the suspended page shows; the page itself stays small.
 */
export function SuspendedAppeal({ onSignIn }: SuspendedAppealProps) {
  const { t } = useTranslation(['auth', 'common']);
  const controls = useAppealSession();
  // Kept when the session must be opened again: the user finds the decision and the note as they left them.
  const [selectedCaseId, setSelectedCaseId] = useState<string | null>(null);
  const [drafts] = useState(() => new Map<string, string>());

  if (controls.end === 'notSuspended' || controls.end === 'statusChanged') {
    return <SignInAgain end={controls.end} onSignIn={onSignIn} />;
  }

  return (
    <section className="flex flex-col gap-md">
      <h2 className="m-0 text-title-md text-on-surface">{t('auth:suspended.appeal.title')}</h2>
      {controls.session ? (
        <SessionDecisions
          session={controls.session}
          controls={controls}
          selectedCaseId={selectedCaseId}
          onSelect={setSelectedCaseId}
          drafts={drafts}
        />
      ) : (
        <AppealSessionForm controls={controls} />
      )}
    </section>
  );
}

function SignInAgain({ end, onSignIn }: { end: 'notSuspended' | 'statusChanged'; onSignIn: () => void }) {
  const { t } = useTranslation(['auth', 'errors']);
  const signIn = useRef<HTMLButtonElement>(null);
  // What was in focus (the form or the list) is gone: the way on takes it.
  useEffect(() => signIn.current?.focus(), []);

  return (
    <section className="flex flex-col gap-sm">
      <p role="alert" className="m-0 text-body-md text-on-surface">
        {end === 'notSuspended' ? t('errors:code.ACCOUNT_NOT_SUSPENDED') : t('auth:suspended.appeal.statusChanged')}
      </p>
      <Button ref={signIn} className="self-start" onClick={onSignIn}>
        {t('auth:login.submit')}
      </Button>
    </section>
  );
}

interface SessionFormValues {
  email: string;
  password: string;
}

function AppealSessionForm({ controls }: { controls: AppealSessionControls }) {
  const { t } = useTranslation(['auth', 'validation', 'common']);
  const knownEmail = useAuthStore((state) => state.user?.email ?? null);
  const schema = useMemo(() => createLoginSchema(t), [t]);
  const {
    register,
    handleSubmit,
    setFocus,
    formState: { errors },
  } = useForm<SessionFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: controls.email ?? knownEmail ?? '', password: '' },
  });
  const onSubmit = handleSubmit((values) => controls.open(values));
  const notice =
    controls.end === 'ended'
      ? t('auth:suspended.appeal.ended')
      : controls.end === 'unavailable'
        ? t('auth:suspended.appeal.unavailable')
        : null;

  // After a session ended the list is gone: the focus goes where the user goes on, the password.
  useEffect(() => {
    if (controls.end === 'ended' || controls.end === 'unavailable') setFocus('password');
  }, [controls.end, setFocus]);

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-sm">
      <p className="m-0 text-body-md text-on-surface-variant">{t('auth:suspended.appeal.prompt')}</p>
      {notice ? (
        <p role="alert" className="m-0 text-body-md text-on-surface">
          {notice}
        </p>
      ) : null}
      <Input
        label={t('auth:login.email')}
        type="email"
        autoComplete="email"
        error={errors.email?.message}
        {...register('email')}
      />
      <PasswordInput
        label={t('auth:login.password')}
        autoComplete="current-password"
        error={errors.password?.message}
        {...register('password')}
      />
      {controls.openError ? <SessionRefusal error={controls.openError} /> : null}
      <Button type="submit" className="self-start" disabled={controls.opening}>
        {controls.opening ? t('auth:suspended.appeal.opening') : t('auth:suspended.appeal.open')}
      </Button>
    </form>
  );
}

/**
 * Why the session did not open. A wrong password, an unverified address or a refused form is the
 * user's to fix, so it carries no diagnostic ids, as on sign-in; any other failure keeps them.
 */
function SessionRefusal({ error }: { error: Error }) {
  const { t } = useTranslation(['auth', 'errors', 'common']);
  const userCaused =
    isParkioApiError(error) &&
    (error.code === 'INVALID_CREDENTIALS' || error.code === 'ACCOUNT_NOT_VERIFIED' || error.status === 400);
  if (userCaused) {
    return <ErrorMessage message={describeLocalizedApiError(error, t).message} />;
  }
  return (
    <FriendlyApiErrorMessage
      error={error}
      mapper={(apiError) => appealSessionRefusal(apiError, t)}
      fallback={t('auth:suspended.appeal.unavailable')}
    />
  );
}

function SessionDecisions({
  session,
  controls,
  selectedCaseId,
  onSelect,
  drafts,
}: {
  session: OpenAppealSession;
  controls: AppealSessionControls;
  selectedCaseId: string | null;
  onSelect: (caseId: string | null) => void;
  drafts: Map<string, string>;
}) {
  const { t } = useTranslation(['auth', 'parking', 'common']);
  const { appealApi } = useParkioSdk();
  const decisions = useAppealDecisions(session, controls);
  const [submitted, setSubmitted] = useState<ModerationAppeal | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const submittedNote = useRef<HTMLDivElement>(null);
  const selected = decisions.data?.find((item) => item.id === selectedCaseId) ?? null;
  const failedRead = decisions.error ? (
    <FriendlyApiErrorMessage error={decisions.error} onRetry={decisions.reload} retrying={decisions.loading} />
  ) : null;

  // The password form that had the focus is gone: the list that replaced it takes it.
  useEffect(() => heading.current?.focus(), []);
  // So does the line that says the appeal went out, once its form is gone.
  useEffect(() => {
    if (submitted) submittedNote.current?.focus();
  }, [submitted]);

  return (
    <div className="flex flex-col gap-md">
      <h3 ref={heading} tabIndex={-1} className="m-0 text-title-sm text-on-surface focus:outline-none">
        {t('parking:reports.casesTitle')}
      </h3>
      {decisions.data === undefined ? (
        (failedRead ?? <LoadingState label={t('common:actions.loading')} />)
      ) : (
        <>
          {failedRead}
          {decisions.data.length === 0 ? (
            <p className="m-0 text-body-md text-on-surface-variant">{t('auth:suspended.appeal.empty')}</p>
          ) : (
            <DecisionsAboutMe
              cases={decisions.data}
              selectedCaseId={selectedCaseId}
              onAppeal={(caseId) => {
                onSelect(caseId);
                setSubmitted(null);
              }}
            />
          )}
        </>
      )}
      {selected ? (
        <div className="flex flex-col gap-sm">
          <p className="m-0 text-label-sm text-on-surface-variant">{t('parking:reports.appealHelp')}</p>
          <AppealForm
            key={selected.id}
            caseId={selected.id}
            // The form keeps its failure while it shows it: only the detached copy, never the request
            // with the token in its headers.
            submit={(request) =>
              appealApi.createAppeal(session.token, request).catch((error: unknown) => {
                throw detachedError(error);
              })
            }
            onSubmitted={(appeal) => {
              drafts.delete(appeal.caseId);
              onSelect(null);
              setSubmitted(appeal);
              decisions.reload();
            }}
            onClosed={decisions.reload}
            onSessionError={controls.endAfter}
            initialNote={drafts.get(selected.id)}
            onNoteChange={(note) => drafts.set(selected.id, note)}
          />
        </div>
      ) : null}
      {submitted ? (
        <div ref={submittedNote} tabIndex={-1} className="flex items-center gap-xs focus:outline-none">
          <Icon name="check_circle" className="text-[16px] leading-none text-secondary" />
          <span className="text-label-sm text-on-surface-variant">{t('parking:reports.appealSubmittedPrefix')}</span>
          <SoftBadge tone={APPEAL_STATUS_TONE[submitted.status]}>
            {enumLabel(submitted.status, t, ['appealStatus', 'enums'])}
          </SoftBadge>
        </div>
      ) : null}
    </div>
  );
}
