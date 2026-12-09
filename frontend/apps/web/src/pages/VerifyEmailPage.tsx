import { isParkioApiError } from '@parkio/api-client';
import { Button, Icon } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { describeAuthError } from '@/api/error-messages';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { localeFromSearchParam } from '@/i18n/localeFromSearchParam';
import { useLocaleStore } from '@/i18n/localeStore';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import { showError, showSuccess } from '@/lib/toast';

type VerifyState = 'verifying' | 'success' | 'error';

export function VerifyEmailPage() {
  const { authApi } = useParkioSdk();
  const { t } = useTranslation(['auth', 'common', 'errors']);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const setLocale = useLocaleStore((s) => s.setLocale);
  const [state, setState] = useState<VerifyState>('verifying');
  const [apiError, setApiError] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | undefined>();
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
    const linkLocale = localeFromSearchParam(searchParams.get('lang'));
    if (linkLocale) {
      setLocale(linkLocale);
    }
  }, [searchParams, setLocale]);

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
    const current = () => mounted.current && sentToken.current === token;
    authApi
      .verifyEmail({ token })
      .then(() => {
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
        setState('error');
        showError(friendly.message);
      });
  }, [authApi, searchParams, t]);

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
            <Icon name="progress_activity" className="animate-spin text-[18px] leading-none text-primary" />
            {t('auth:verifyEmail.verifying')}
          </p>
        ) : null}
        {state === 'success' ? (
          <>
            <p className="m-0 text-body-md text-on-surface-variant">{t('auth:verifyEmail.successBody')}</p>
            <Button type="button" onClick={() => navigate('/login')} className="w-full">
              {t('auth:verifyEmail.signIn')}
              <Icon name="arrow_forward" className="text-[18px] leading-none" />
            </Button>
          </>
        ) : null}
        {state === 'error' ? (
          <>
            <ErrorMessage
              message={apiError ?? t('auth:verifyEmail.invalidLink')}
              traceId={traceId}
            />
            <Button type="button" onClick={() => navigate('/login')} className="w-full">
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
