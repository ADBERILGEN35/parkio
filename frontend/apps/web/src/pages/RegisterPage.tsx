import { zodResolver } from '@hookform/resolvers/zod';
import { isParkioApiError } from '@parkio/api-client';
import type { ParkioLocale } from '@parkio/types';
import { passwordRequirementState, type RegisterProfileFormValues } from '@parkio/validation';
import { Button, Icon, Input } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { useId, useMemo, useState, useEffect } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { describeAuthError, isConnectionFailure } from '@/api/error-messages';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import type { CheckEmailState } from '@/pages/CheckEmailPage';
import { AuthPageRestoring } from '@/pages/auth/AuthPageRestoring';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import { forgetRegisterDraft, keepRegisterDraft, registerDraftFor } from '@/pages/auth/registerDraft';
import { setPendingProfile } from '@/auth/pendingProfile';
import { authPageReturnTarget } from '@/auth/redirect';
import { usePublicAuthState } from '@/auth/usePublicAuthState';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { localeFromSearchParam } from '@/i18n/localeFromSearchParam';
import { useLocaleStore } from '@/i18n/localeStore';
import { useLinkLocalePhase } from '@/i18n/useLinkLocale';
import {
  createRegisterProfileSchema,
  getPasswordRequirements,
} from '@/lib/validation/localized-schemas';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
import { WAITLIST_URL, useRegistrationModeState } from '@/auth/useRegistrationMode';
import { trackProductEvent } from '@/services/productAnalytics';

function registrationLocale(linkLocale: ParkioLocale | null, language: string): ParkioLocale {
  if (linkLocale) return linkLocale;
  return language === 'en' ? 'en' : 'tr';
}

/** Holds the invite token for this tab: it leaves the address at once, and a reload must not lose it. */
const INVITE_STORAGE_KEY = 'parkio.registerInvite';

function readStoredInvite(): string | null {
  try {
    return window.sessionStorage.getItem(INVITE_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeInvite(token: string | null) {
  try {
    if (token) {
      window.sessionStorage.setItem(INVITE_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(INVITE_STORAGE_KEY);
    }
  } catch {
    // Storage is blocked: the token lives as long as the page does.
  }
}

function mapSignupFailureReason(error: unknown): 'validation' | 'network' | 'unknown' {
  if (isParkioApiError(error) && error.fieldErrors?.length) return 'validation';
  if (isConnectionFailure(error) || error instanceof TypeError) return 'network';
  return 'unknown';
}

const LINK_BUTTON_CLASSES =
  'inline-flex min-h-11 items-center justify-center rounded-full px-lg py-sm text-center text-label-md font-semibold';
const PRIMARY_LINK_CLASSES = `${LINK_BUTTON_CLASSES} bg-primary text-on-primary`;
const OUTLINE_LINK_CLASSES = `${LINK_BUTTON_CLASSES} border border-outline text-on-surface`;

/** A success status whose body does not name the new account: nothing confirms the registration. */
class UnreadableRegistrationAnswer extends Error {}

/**
 * A proxy or the gateway answered because auth-service did not: the account may exist. The gateway's 503 belongs
 * here too: it says the same when auth-service was not reached and when the connection ended before its answer.
 */
function isAnswerMissing(error: unknown): boolean {
  return isParkioApiError(error) && [502, 503, 504].includes(error.status);
}

export function RegisterPage() {
  const { authStore, sdk } = useAppRuntime();
  const { authApi } = sdk;
  const { t, i18n } = useTranslation(['auth', 'common', 'validation', 'errors']);
  const termsErrorId = useId();
  const navigate = useNavigate();
  const { key: entryKey, state: locationState } = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  // D-D6: a visitor who is signed in is sent on, and a direct load restores the session first.
  const publicAuth = usePublicAuthState();
  const onPage = useOnPage();
  const { isAnotherSignedIn } = useSignedInAccount();
  const [draft] = useState(() => registerDraftFor(authStore, entryKey));
  useEffect(() => {
    forgetRegisterDraft(authStore);
  }, [authStore]);
  const setLocale = useLocaleStore((s) => s.setLocale);
  const linkPhase = useLinkLocalePhase();
  const [inviteToken, setInviteToken] = useState<string | null>(
    () => searchParams.get('invite')?.trim() || readStoredInvite(),
  );
  /** Explicit `lang` from the invite URL; wins over persisted browser language. */
  const [linkLocale, setLinkLocale] = useState<ParkioLocale | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | undefined>();
  const {
    mode: registrationMode,
    confirmed: registrationModeConfirmed,
    retry: retryRegistrationMode,
  } = useRegistrationModeState();

  const schema = useMemo(() => createRegisterProfileSchema(t), [t]);
  const requirements = useMemo(() => getPasswordRequirements(t), [t]);

  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<RegisterProfileFormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      displayName: '',
      email: '',
      ...draft,
      password: '',
      confirmPassword: '',
      termsAccepted: false,
    },
  });
  const passwordValue = watch('password') ?? '';
  const passwordState = passwordRequirementState(passwordValue);

  useEffect(() => {
    // The link is for a visitor who is signed out: a signed-in one is sent on with it unused (D-D6).
    if (publicAuth !== 'signed-out') {
      return;
    }
    const token = searchParams.get('invite')?.trim() || null;
    // Only a settled signed-out visitor takes the link's language. Until the restore settles it
    // stays in the address (the layout shows it without storing it); a session never takes it.
    const lang = linkPhase === 'signed-out' ? localeFromSearchParam(searchParams.get('lang')) : null;
    if (!token && !lang) {
      return;
    }
    const next = new URLSearchParams(searchParams);
    let changed = false;
    if (token) {
      setInviteToken(token);
      storeInvite(token);
      next.delete('invite');
      changed = true;
    }
    if (lang) {
      setLinkLocale(lang);
      setLocale(lang);
      next.delete('lang');
      changed = true;
    }
    if (changed) {
      setSearchParams(next, { replace: true });
    }
  }, [publicAuth, linkPhase, searchParams, setSearchParams, setLocale]);

  // Only on the server's word: "closed" is also the guess before its answer and after a failed
  // check, and dropping the invite then would lose it on a reload.
  useEffect(() => {
    if (registrationModeConfirmed && registrationMode === 'CLOSED') {
      storeInvite(null);
    }
  }, [registrationMode, registrationModeConfirmed]);

  const onSubmit = handleSubmit(async (values) => {
    // As the server stores it: the schema strips it the way auth-service does.
    const { displayName } = values;
    setApiError(null);
    setTraceId(undefined);
    trackProductEvent('auth_signup_attempted');
    try {
      const registered = await authApi.register({
        email: values.email,
        password: values.password,
        // D-D5: the profile starts with this name, in whichever browser the account first signs in.
        displayName,
        locale: registrationLocale(linkLocale, i18n.language),
        inviteToken: inviteToken ?? undefined,
      });
      const registeredId: unknown =
        registered && typeof registered === 'object' ? registered.user?.id : undefined;
      if (typeof registeredId !== 'string' || !registeredId) {
        throw new UnreadableRegistrationAnswer();
      }
      // For an auth-service that ignores the name: bind it to the account the backend just created.
      setPendingProfile({ displayName }, registeredId);
      storeInvite(null);
      keepRegisterDraft(authStore, entryKey, {
        displayName: values.displayName,
        email: values.email,
      });
      trackProductEvent('auth_signup_api_succeeded');
      // The form may have been left by now. Its sender is still told what comes next, but not moved;
      // somebody who has signed in since is told nothing, and never shown the address.
      if (isAnotherSignedIn()) return;
      showSuccess(t('auth:register.success'));
      if (!onPage.current) return;
      // The address travels in navigation state, never in the URL (CL-F39.1).
      navigate('/check-email', {
        state: { email: values.email.trim(), fromRegister: true } satisfies CheckEmailState,
      });
    } catch (error) {
      trackProductEvent('auth_signup_failed', {
        authFailureReason: mapSignupFailureReason(error),
      });
      const unreadable = error instanceof UnreadableRegistrationAnswer;
      const friendly = unreadable
        ? { message: t('auth:register.unreadableAnswer'), traceId: undefined, fieldErrors: undefined }
        : describeAuthError(error, t('errors:auth.registrationFailed'), t, {
          timeoutMessage: t('errors:auth.timedOutMailMaySend'),
        });
      const answerMissing = isAnswerMissing(error);
      if (!onPage.current) {
        // Away from the form, what was wrong with it says little: that there is no account counts,
        // and that there may be one after an answer that never came or cannot be read.
        const told =
          answerMissing || isConnectionFailure(error)
            ? 'errors:auth.timedOutMailMaySend'
            : 'errors:auth.registrationFailed';
        if (!isAnotherSignedIn()) showError(unreadable ? friendly.message : t(told));
        return;
      }
      if (isParkioApiError(error) && error.code === 'WEAK_PASSWORD') {
        // The user's to fix, under the field it concerns: no diagnostic id.
        setError('password', { message: t('validation:password.weak') }, { shouldFocus: true });
        return;
      }
      // One announcement: the inline alert below the form.
      setApiError(answerMissing ? t('errors:auth.timedOutMailMaySend') : friendly.message);
      setTraceId(friendly.traceId);
      friendly.fieldErrors?.forEach((fe) => {
        if (fe.field === 'email' || fe.field === 'password') {
          setError(fe.field, { message: fe.message });
        } else if (fe.field === 'displayName') {
          setError('displayName', {
            message: t('validation:field.invalid', { label: t('auth:register.displayName') }),
          });
        }
      });
    }
  });

  if (publicAuth === 'signed-in') {
    return <Navigate to={authPageReturnTarget(searchParams, locationState)} replace />;
  }
  if (publicAuth === 'restoring') {
    return <AuthPageRestoring />;
  }

  if (registrationMode === 'CHECKING') {
    return (
      <AuthSplitLayout title={t('auth:register.title')} subtitle={t('auth:register.subtitle')}>
        <p className="m-0 flex items-center gap-sm text-body-md text-on-surface-variant" role="status">
          <Icon name="progress_activity" className="animate-spin text-[1.125rem] leading-none text-primary" />
          {t('auth:register.checkingMode')}
        </p>
      </AuthSplitLayout>
    );
  }

  if (registrationMode === 'UNAVAILABLE') {
    return (
      <AuthSplitLayout
        title={t('auth:register.modeUnavailableTitle')}
        subtitle={t('auth:register.modeUnavailableMessage')}
      >
        <div className="flex flex-col gap-sm">
          <Button type="button" onClick={retryRegistrationMode} className="w-full">
            <Icon name="refresh" className="text-[1.125rem] leading-none" />
            {t('auth:register.retryMode')}
          </Button>
          <Link to="/login" className={OUTLINE_LINK_CLASSES}>
            {t('auth:register.signInLink')}
          </Link>
        </div>
      </AuthSplitLayout>
    );
  }

  // Without its token an invited sign-up can only be refused, so the page says how to get in.
  const inviteMissing = registrationMode === 'INVITE' && !inviteToken;
  if (registrationMode === 'CLOSED' || inviteMissing) {
    return (
      <AuthSplitLayout
        title={t(inviteMissing ? 'auth:register.inviteOnlyTitle' : 'auth:register.closedTitle')}
        subtitle={t(inviteMissing ? 'auth:register.inviteOnlyMessage' : 'auth:register.closedMessage')}
      >
        <div className="flex flex-col gap-sm">
          {inviteMissing ? null : (
            <a href={WAITLIST_URL} target="_blank" rel="noopener noreferrer" className={PRIMARY_LINK_CLASSES}>
              {t('auth:register.joinWaitlist')}
            </a>
          )}
          <Link to="/explore" className={inviteMissing ? PRIMARY_LINK_CLASSES : OUTLINE_LINK_CLASSES}>
            {t('auth:register.exploreLive')}
          </Link>
          <Link to="/login" className={OUTLINE_LINK_CLASSES}>
            {t('auth:register.signInLink')}
          </Link>
          {inviteMissing ? (
            <a
              href="https://parkio.dev/"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-xs self-center text-center text-label-sm font-medium text-on-surface-variant underline-offset-2 hover:text-on-surface hover:underline focus:outline-none focus-visible:rounded-sm focus-visible:ring-2 focus-visible:ring-primary"
            >
              {t('auth:register.learnMoreAboutParkio')}
            </a>
          ) : null}
        </div>
      </AuthSplitLayout>
    );
  }

  return (
    <AuthSplitLayout title={t('auth:register.title')} subtitle={t('auth:register.subtitle')}>
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-md">
        <Input
          label={t('auth:register.displayName')}
          placeholder={t('auth:register.displayNameExample')}
          autoComplete="nickname"
          error={errors.displayName?.message}
          {...register('displayName')}
        />
        <Input
          label={t('auth:register.email')}
          type="email"
          autoComplete="email"
          error={errors.email?.message}
          {...register('email')}
        />
        <PasswordInput
          label={t('auth:register.password')}
          autoComplete="new-password"
          error={errors.password?.message}
          {...register('password')}
        />
        <ul className="m-0 grid list-none gap-1 p-0 text-label-sm text-on-surface-variant">
          {requirements.map((requirement) => {
            const met = passwordState[requirement.id];
            return (
              <li
                key={requirement.id}
                className={met ? 'text-success' : 'text-on-surface-variant'}
                aria-live="polite"
              >
                {met ? t('auth:register.requirementMet') : t('auth:register.requirementNeeded')}{' '}
                {requirement.label}
              </li>
            );
          })}
        </ul>
        <PasswordInput
          label={t('auth:register.confirmPassword')}
          autoComplete="new-password"
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />

        <div className="flex flex-col gap-xs">
          <label className="flex items-start gap-sm text-body-md text-on-surface">
            <input
              type="checkbox"
              className="mt-[3px] h-4 w-4 shrink-0 rounded border-outline-variant text-primary focus:ring-primary"
              aria-invalid={errors.termsAccepted ? true : undefined}
              aria-describedby={errors.termsAccepted ? termsErrorId : undefined}
              {...register('termsAccepted')}
            />
            <span>
              {t('auth:register.termsPrefix')}{' '}
              {/* parkio.dev publishes both documents in English only (#811). A new tab keeps the typed form. */}
              <a
                href="https://parkio.dev/terms/"
                hrefLang="en"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-primary hover:underline"
              >
                {t('auth:register.terms')}
              </a>{' '}
              {t('auth:register.termsAnd')}{' '}
              <a
                href="https://parkio.dev/privacy/"
                hrefLang="en"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold text-primary hover:underline"
              >
                {t('auth:register.privacy')}
              </a>
              .
            </span>
          </label>
          <p className="m-0 text-label-sm text-on-surface-variant">
            {t('auth:register.legalEnglishOnly')}
          </p>
          {errors.termsAccepted?.message ? (
            <span id={termsErrorId} role="alert" className="text-label-sm text-error">
              {errors.termsAccepted.message}
            </span>
          ) : null}
        </div>

        {apiError ? <ErrorMessage message={apiError} traceId={traceId} /> : null}

        <Button type="submit" busy={isSubmitting} className="w-full">
          {isSubmitting ? t('auth:register.submitting') : t('auth:register.submit')}
          {isSubmitting ? null : <Icon name="arrow_forward" className="text-[1.125rem] leading-none" />}
        </Button>
      </form>

      <p className="m-0 mt-md text-center text-body-md text-on-surface-variant">
        {t('auth:register.hasAccount')}{' '}
        <Link to="/login" className="font-semibold text-primary hover:underline">
          {t('auth:register.signInLink')}
        </Link>
      </p>
    </AuthSplitLayout>
  );
}
