import {
  AccountNotActiveError,
  AccountNotVerifiedError,
  UnauthorizedError,
  isParkioApiError,
} from '@parkio/api-client';
import { zodResolver } from '@hookform/resolvers/zod';
import type { LoginFormValues } from '@parkio/validation';
import { Button, Icon, Input } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { CheckEmailState } from '@/pages/CheckEmailPage';
import { describeAuthError, isConnectionFailure } from '@/api/error-messages';
import { useAppRuntime, useParkioSdk } from '@/app/AppRuntimeContext';
import { AuthPageRestoring } from '@/pages/auth/AuthPageRestoring';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import { useMapFilesAhead } from '@/pages/auth/useMapFilesAhead';
import { getPendingProfileFor } from '@/auth/pendingProfile';
import { authPageReturnTarget } from '@/auth/redirect';
import { useAuthStore } from '@/auth/store';
import { usePublicAuthState } from '@/auth/usePublicAuthState';
import { WAITLIST_URL, useRegistrationMode } from '@/auth/useRegistrationMode';
import { createLoginSchema } from '@/lib/validation/localized-schemas';
import { showSuccess } from '@/lib/toast';
import { trackProductEvent } from '@/services/productAnalytics';

function mapLoginFailureReason(error: unknown): 'invalid_credentials' | 'not_verified' | 'validation' | 'network' | 'unknown' {
  if (isConnectionFailure(error) || error instanceof TypeError) return 'network';
  if (error instanceof AccountNotVerifiedError) return 'not_verified';
  if (error instanceof UnauthorizedError) return 'invalid_credentials';
  if (isParkioApiError(error) && error.fieldErrors?.length) return 'validation';
  return 'unknown';
}

/** Whether `error` is the rejection of a sign-in whose wait was cancelled (#768). */
function isCancelled(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

export function LoginPage() {
  const { authApi } = useParkioSdk();
  const { authSession } = useAppRuntime();
  const { t } = useTranslation(['auth', 'common', 'validation', 'errors']);
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const passwordResetSuccess = searchParams.get('passwordReset') === 'success';
  const beginProvisioning = useAuthStore((s) => s.beginProvisioning);
  const signedOutForAnotherAccount = useAuthStore((s) => s.signedOutForAnotherAccount);
  // Shown for this visit only: the store forgets it once the page has it, so a later visit to
  // the sign-in page does not repeat news that is no longer fresh.
  const endedElsewhereNow = useAuthStore((s) => s.sessionEndedElsewhere);
  // D-P15: the server refused to renew the session, and the tab signed out.
  const renewalRefusedNow = useAuthStore((s) => s.sessionRenewalRefused);
  const sessionEndNoticeShown = useAuthStore((s) => s.sessionEndNoticeShown);
  const sessionEndNow = renewalRefusedNow
    ? 'auth:login.sessionRenewalRefused'
    : endedElsewhereNow
      ? 'auth:login.sessionEndedElsewhere'
      : null;
  const [sessionEndNotice, setSessionEndNotice] = useState(sessionEndNow);
  if (sessionEndNow && sessionEndNow !== sessionEndNotice) setSessionEndNotice(sessionEndNow);
  useEffect(() => {
    if (sessionEndNow) sessionEndNoticeShown();
  }, [sessionEndNow, sessionEndNoticeShown]);
  const sessionNotice = signedOutForAnotherAccount
    ? 'auth:login.signedOutForAnotherAccount'
    : sessionEndNotice;
  // D-D6: a visitor who is signed in is sent on, and a direct load restores the session first.
  const publicAuth = usePublicAuthState();
  /** This page's own sign-in is under way or done: the page moves the visitor itself then. */
  const [signingIn, setSigningIn] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [waitingForTurn, setWaitingForTurn] = useState(false);
  const [traceId, setTraceId] = useState<string | undefined>();
  /** The address of an account that still needs verifying, for the resend form; never in the URL. */
  const [unverifiedEmail, setUnverifiedEmail] = useState<string | null>(null);
  const registrationMode = useRegistrationMode();
  // Aborted when the page goes (#768): a sign-in still waiting for its turn is cancelled, and one
  // whose login has gone out finishes without the page doing anything more.
  const pageGone = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    pageGone.current = controller;
    return () => controller.abort();
  }, []);

  const schema = useMemo(() => createLoginSchema(t), [t]);
  const {
    register,
    handleSubmit,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<LoginFormValues>({ resolver: zodResolver(schema) });

  const returnTarget = authPageReturnTarget(searchParams, location.state);
  useMapFilesAhead(publicAuth === 'signed-out' && /^\/map(?:\?|$)/.test(returnTarget));
  // The sign-in page leaves history once the visitor is in: Back does not return to the form (D-D6).
  const navigateToReturnTarget = () => {
    navigate(returnTarget, { replace: true });
  };

  const onSubmit = handleSubmit(async (values) => {
    setSigningIn(true);
    setApiError(null);
    setTraceId(undefined);
    setUnverifiedEmail(null);
    trackProductEvent('auth_login_attempted');
    const signal = pageGone.current?.signal;
    try {
      // The sign-in takes its turn with this browser's session refreshes and sign-out revokes, so
      // its refresh cookie is the one that stays (#750), and adopts the session it answers with.
      const result = await authSession.signIn(
        () => {
          // The turn has come, so the wait is over (#768).
          setWaitingForTurn(false);
          return authApi.login(values);
        },
        { onWaiting: () => setWaitingForTurn(true), signal },
      );
      if (!result.accessToken) {
        throw new Error(t('auth:login.missingToken'));
      }
      trackProductEvent('auth_login_api_succeeded');
      // Only the account that registered the pending fields may resume preparation;
      // another account's pending data is discarded here.
      const preparing = Boolean(getPendingProfileFor(result.user.id));
      if (preparing) {
        beginProvisioning();
      }
      if (signal?.aborted) {
        // The visitor has left (#768). The session stays, and so does its provisioning, which their
        // next protected page shows (#778); but the page moves them nowhere.
        return;
      }
      showSuccess(t('auth:login.success'));
      if (preparing) {
        navigate('/preparing', { replace: true });
      } else {
        navigateToReturnTarget();
      }
    } catch (error) {
      setSigningIn(false);
      if (signal?.aborted && isCancelled(error)) {
        // The visitor left while the sign-in still waited for its turn: no login went out (#778).
        trackProductEvent('auth_login_cancelled');
        return;
      }
      trackProductEvent('auth_login_failed', {
        authFailureReason: mapLoginFailureReason(error),
      });
      if (signal?.aborted) {
        // The visitor left while the login was under way: there is no page left to tell (#768).
        return;
      }
      if (error instanceof AccountNotActiveError) {
        // The SDK has already marked the account not active (onAccountNotActive). The protected
        // route renders the suspended page, as after a refused token refresh or mid-session.
        navigateToReturnTarget();
        return;
      }
      const friendly = describeAuthError(error, t('errors:auth.loginFailed'), t);
      // One announcement: the inline alert. A wrong password or an unverified address is the
      // user's to fix, so it carries no diagnostic id.
      const userCaused = error instanceof UnauthorizedError || error instanceof AccountNotVerifiedError;
      setApiError(friendly.message);
      setTraceId(userCaused ? undefined : friendly.traceId);
      if (error instanceof AccountNotVerifiedError) {
        setUnverifiedEmail(values.email.trim());
      }
      friendly.fieldErrors?.forEach((fe) => {
        if (fe.field === 'email' || fe.field === 'password') {
          setError(fe.field, { message: fe.message });
        }
      });
    } finally {
      setWaitingForTurn(false);
    }
  });

  if (publicAuth === 'signed-in' && !signingIn) {
    return <Navigate to={returnTarget} replace />;
  }
  if (publicAuth === 'restoring') {
    return <AuthPageRestoring />;
  }

  return (
    <AuthSplitLayout title={t('auth:login.title')} subtitle={t('auth:login.subtitle')}>
      {sessionNotice ? (
        <p className="mb-md rounded-2xl bg-warning/10 px-md py-sm text-body-md text-on-surface" role="status">
          {t(sessionNotice)}
        </p>
      ) : null}
      {passwordResetSuccess ? (
        <p className="mb-md rounded-2xl bg-success/10 px-md py-sm text-body-md text-success" role="status">
          {t('auth:login.passwordResetSuccess')}
        </p>
      ) : null}
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-md">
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

        <div className="flex items-center justify-between gap-sm tight:flex-wrap">
          <p className="m-0 text-label-md text-on-surface-variant">{t('auth:login.sessionHint')}</p>
          <Link
            to="/forgot-password"
            className="shrink-0 whitespace-nowrap text-label-md font-semibold text-primary hover:underline"
          >
            {t('auth:login.forgotPassword')}
          </Link>
        </div>

        {apiError ? <ErrorMessage message={apiError} traceId={traceId} /> : null}
        {unverifiedEmail ? (
          <Link
            to="/check-email"
            state={{ email: unverifiedEmail } satisfies CheckEmailState}
            className="self-start text-label-md font-semibold text-primary hover:underline"
          >
            {t('auth:login.resendVerification')}
          </Link>
        ) : null}

        <div>
          <Button type="submit" busy={isSubmitting} className="w-full">
            {isSubmitting ? t('auth:login.submitting') : t('auth:login.submit')}
            {isSubmitting ? null : <Icon name="arrow_forward" className="text-[1.125rem] leading-none" />}
          </Button>
          {/* In place before it speaks, so screen readers announce the wait. */}
          <p
            role="status"
            className={
              waitingForTurn ? 'm-0 mt-sm text-center text-body-sm text-on-surface-variant' : 'm-0'
            }
          >
            {waitingForTurn ? t('auth:login.waitingForSession') : null}
          </p>
        </div>
      </form>

      <p className="m-0 mt-md text-center text-body-md text-on-surface-variant">
        <Link to="/explore" className="font-semibold text-primary hover:underline">
          {t('auth:login.exploreWithoutAccount')}
        </Link>
      </p>

      <p className="m-0 mt-sm text-center text-body-md text-on-surface-variant">
        {t('auth:login.noAccount')}{' '}
        {registrationMode === 'CLOSED' ? (
          <a
            href={WAITLIST_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-primary hover:underline"
          >
            {t('auth:register.joinWaitlist')}
          </a>
        ) : (
          <Link to="/register" className="font-semibold text-primary hover:underline">
            {t('auth:login.registerLink')}
          </Link>
        )}
      </p>
    </AuthSplitLayout>
  );
}
