import { isParkioApiError } from '@parkio/api-client';
import { Button, Icon } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { describeAuthError } from '@/api/error-messages';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { focusPageContent } from '@/components/routeFocus';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import { forgetRegisterDraft } from '@/pages/auth/registerDraft';
import { showError, showSuccess } from '@/lib/toast';

type VerifyState = 'verifying' | 'success' | 'error';

export function VerifyEmailPage() {
  const { authStore, sdk } = useAppRuntime();
  const { authApi } = sdk;
  const { t } = useTranslation(['auth', 'common', 'errors']);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [state, setState] = useState<VerifyState>('verifying');
  const [apiError, setApiError] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | undefined>();
  // The failure says nothing about the link: a broken connection, a busy server.
  const [canRetry, setCanRetry] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The server spends a verification token on first use, so it is sent once per token even
  // when this effect runs again (StrictMode, or `t` changing after the link's lang applies).
  const sentToken = useRef<string | null>(null);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const token = searchParams.get('token');
    if (!token) {
      setState('error');
      setApiError(t('auth:verifyEmail.invalidLink'));
      return;
    }

    if (sentToken.current === token) {
      return;
    }
    sentToken.current = token;
    setCanRetry(false);
    const current = () => mounted.current && sentToken.current === token;
    authApi
      .verifyEmail({ token })
      .then(() => {
        // The registration is complete: Back to the register page has nothing left to correct.
        forgetRegisterDraft(authStore);
        if (current()) {
          setState('success');
          showSuccess(t('auth:verifyEmail.successToast'));
        }
      })
      .catch((error) => {
        if (!current()) return;
        // A link is spent on first use (CL-F35), so a second click, a second device or a mail
        // scanner gets INVALID_VERIFICATION_TOKEN for an account that may already be verified.
        // The copy covers both outcomes; the server keeps no token to tell them apart. It is
        // rendered from the active locale (no stored message), so a link's lang applies.
        if (isParkioApiError(error) && error.code === 'INVALID_VERIFICATION_TOKEN') {
          setApiError(null);
          setTraceId(error.traceId || undefined);
          setState('error');
          showError(t('auth:verifyEmail.invalidLink'));
          return;
        }
        const friendly = describeAuthError(error, t('errors:auth.verifyFailed'), t);
        setApiError(friendly.message);
        setTraceId(friendly.traceId);
        setCanRetry(true);
        setState('error');
        showError(friendly.message);
      });
  }, [attempt, authApi, authStore, searchParams, t]);

  const retry = () => {
    sentToken.current = null;
    setState('verifying');
    setAttempt((count) => count + 1);
    // The button goes away while the link is checked again.
    focusPageContent();
  };

  return (
    <AuthSplitLayout
      title={state === 'success' ? t('auth:verifyEmail.titleSuccess') : t('auth:verifyEmail.title')}
      subtitle={
        state === 'success'
          ? t('auth:verifyEmail.subtitleSuccess')
          : state === 'error'
            ? t('auth:verifyEmail.subtitleError')
            : t('auth:verifyEmail.subtitle')
      }
    >
      <div className="flex flex-col gap-md">
        {state === 'verifying' ? (
          <p
            className="m-0 flex items-center gap-sm text-body-md text-on-surface-variant"
            role="status"
            aria-live="polite"
          >
            <Icon name="progress_activity" className="animate-spin text-[1.125rem] leading-none text-primary" />
            {t('auth:verifyEmail.verifying')}
          </p>
        ) : null}
        {state === 'success' ? (
          <>
            <p className="m-0 text-body-md text-on-surface-variant">{t('auth:verifyEmail.successBody')}</p>
            <Button type="button" onClick={() => navigate('/login')} className="w-full">
              {t('auth:verifyEmail.signIn')}
              <Icon name="arrow_forward" className="text-[1.125rem] leading-none" />
            </Button>
          </>
        ) : null}
        {state === 'error' ? (
          <>
            <ErrorMessage
              message={apiError ?? t('auth:verifyEmail.invalidLink')}
              traceId={traceId}
            />
            {canRetry ? (
              <Button type="button" onClick={retry} className="w-full">
                {t('common:actions.retry')}
              </Button>
            ) : null}
            <Button
              type="button"
              variant={canRetry ? 'secondary' : 'primary'}
              onClick={() => navigate('/login')}
              className="w-full"
            >
              {t('auth:verifyEmail.signIn')}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => navigate('/check-email')}
              className="w-full"
            >
              {t('auth:verifyEmail.requestNewLink')}
            </Button>
          </>
        ) : null}
      </div>
    </AuthSplitLayout>
  );
}
