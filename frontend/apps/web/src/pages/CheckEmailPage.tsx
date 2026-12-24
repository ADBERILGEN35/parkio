import { Button, Icon, Input } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { describeAuthError } from '@/api/error-messages';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { describeWait } from '@/i18n/map-api-error';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import { mailPauseSeconds, startMailPause } from '@/pages/auth/mailPause';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
import { createForgotPasswordSchema } from '@/lib/validation/localized-schemas';

/**
 * Navigation state the register page passes. The address is kept out of the URL so it
 * does not end up in browser history, server/proxy logs or referrers (CL-F39.1). Without
 * state (a direct visit) the field starts empty and the visitor types the address.
 * `fromRegister`: the page before this one is the sign-up form, which still holds what was typed.
 */
export type CheckEmailState = { email?: string; fromRegister?: boolean };

function emailFromState(state: unknown): string {
  const email = (state as CheckEmailState | null)?.email;
  return typeof email === 'string' ? email : '';
}

export function CheckEmailPage() {
  const { authApi } = useParkioSdk();
  const { t, i18n } = useTranslation(['auth', 'common', 'validation', 'errors']);
  const location = useLocation();
  const navigate = useNavigate();
  const fromRegister = (location.state as CheckEmailState | null)?.fromRegister === true;
  const [email, setEmail] = useState(() => emailFromState(location.state));
  const [emailError, setEmailError] = useState<string | undefined>();
  const emailRef = useRef<HTMLInputElement>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | undefined>();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const onPage = useOnPage();
  const { isAnotherSignedIn } = useSignedInAccount();

  async function resend() {
    if (!email.trim()) return;
    setMessage(null);
    setApiError(null);
    setTraceId(undefined);
    // The rule of the other forms that ask for an address only.
    const checked = createForgotPasswordSchema(t).safeParse({ email: email.trim() });
    if (!checked.success) {
      setEmailError(checked.error.issues[0]?.message);
      emailRef.current?.focus();
      return;
    }
    const pause = mailPauseSeconds(authApi, 'verification', checked.data.email);
    if (pause > 0) {
      setApiError(`${t('auth:checkEmail.justAsked')} ${describeWait(pause, t)}`);
      return;
    }
    setIsSubmitting(true);
    try {
      await authApi.resendVerification({
        email: checked.data.email,
        locale: i18n.language === 'en' ? 'en' : 'tr',
      });
      startMailPause(authApi, 'verification', checked.data.email);
      // Whoever has signed in since is told nothing of it, nor of a failure.
      if (isAnotherSignedIn()) return;
      const resent = t('auth:checkEmail.resent');
      setMessage(resent);
      showSuccess(resent);
    } catch (error) {
      if (isAnotherSignedIn()) return;
      const friendly = describeAuthError(error, t('errors:auth.resendFailed'), t, {
        timeoutMessage: t('errors:auth.timedOutMailMaySend'),
      });
      setApiError(friendly.message);
      setTraceId(friendly.traceId);
      if (!onPage.current) showError(friendly.message);
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <AuthSplitLayout title={t('auth:checkEmail.title')} subtitle={t('auth:checkEmail.subtitle')}>
      <form
        noValidate
        className="flex flex-col gap-md"
        onSubmit={(event) => {
          event.preventDefault();
          void resend();
        }}
      >
        <p className="m-0 text-body-md text-on-surface-variant">{t('auth:checkEmail.body')}</p>
        <p className="m-0 text-body-md text-on-surface-variant">
          {`${t('auth:checkEmail.spam')} ${t('auth:checkEmail.validity')}`}
        </p>
        <Input
          ref={emailRef}
          label={t('auth:checkEmail.email')}
          type="email"
          autoComplete="email"
          value={email}
          error={emailError}
          onChange={(event) => {
            setEmail(event.target.value);
            setEmailError(undefined);
          }}
        />
        <p className="m-0 text-body-md text-on-surface-variant">
          {t('auth:checkEmail.wrongAddress')}{' '}
          <Link
            to="/register"
            onClick={(event) => {
              // Back to the filled form; a press that opens a tab or window stays one.
              if (!fromRegister || event.ctrlKey || event.metaKey || event.shiftKey) return;
              event.preventDefault();
              navigate(-1);
            }}
            className="font-semibold text-primary hover:underline"
          >
            {t('auth:checkEmail.changeAddress')}
          </Link>
        </p>
        {message ? <p className="m-0 text-body-md text-success">{message}</p> : null}
        {apiError ? <ErrorMessage message={apiError} traceId={traceId} /> : null}
        <Button type="submit" disabled={!email.trim()} busy={isSubmitting} className="w-full">
          {isSubmitting ? t('auth:checkEmail.sending') : t('auth:checkEmail.resend')}
          {isSubmitting ? null : <Icon name="send" className="text-[1.125rem] leading-none" />}
        </Button>
        <p className="m-0 text-center text-body-md text-on-surface-variant">
          {t('auth:checkEmail.alreadyVerified')}{' '}
          <Link to="/login" className="font-semibold text-primary hover:underline">
            {t('auth:checkEmail.signInLink')}
          </Link>
        </p>
      </form>
    </AuthSplitLayout>
  );
}
