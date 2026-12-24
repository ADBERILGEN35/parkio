import { zodResolver } from '@hookform/resolvers/zod';
import { isParkioApiError } from '@parkio/api-client';
import { passwordRequirementState, type ResetPasswordFormValues } from '@parkio/validation';
import { Button, Icon } from '@parkio/ui';
import { ErrorMessage } from '@/components/ErrorMessage';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { useEffect, useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { describeAuthError } from '@/api/error-messages';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { AuthSplitLayout } from '@/pages/auth/AuthSplitLayout';
import {
  createResetPasswordSchema,
  getPasswordRequirements,
} from '@/lib/validation/localized-schemas';
import { showError, showSuccess } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';

/** What the server said of a link's token before the form (C12). */
interface LinkCheck {
  readonly token: string;
  readonly refused: boolean;
}

export function ResetPasswordPage() {
  const {
    authSession,
    sdk: { authApi, passwordResetApi },
  } = useAppRuntime();
  const { t } = useTranslation(['auth', 'common', 'validation', 'errors']);
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  // The reset can be answered after an account has signed in here: the page then leaves it alone.
  const { isAnotherSignedIn } = useSignedInAccount();
  const token = searchParams.get('token') ?? '';
  const [apiError, setApiError] = useState<string | null>(null);
  const [traceId, setTraceId] = useState<string | undefined>();
  /** The server refused the link's token: it was used, replaced or has expired. */
  const [linkRefused, setLinkRefused] = useState(false);
  const [linkCheck, setLinkCheck] = useState<LinkCheck | null>(null);

  // E2E-WA-32: a dead link is explained before the visitor types a new password.
  useEffect(() => {
    if (!token) return;
    let current = true;
    passwordResetApi.checkResetToken({ token }).then(
      () => {
        if (current) setLinkCheck({ token, refused: false });
      },
      (error: unknown) => {
        // Only INVALID_RESET_TOKEN says the link is dead. Any other answer (an older gateway's 401, no
        // connection, a server error) says nothing about it: the form shows and the reset decides.
        if (current) {
          setLinkCheck({
            token,
            refused: isParkioApiError(error) && error.code === 'INVALID_RESET_TOKEN',
          });
        }
      },
    );
    return () => {
      current = false;
    };
  }, [passwordResetApi, token]);
  const checkingLink = Boolean(token) && linkCheck?.token !== token;
  const refused = linkRefused || (linkCheck?.token === token && linkCheck.refused);

  const schema = useMemo(() => createResetPasswordSchema(t), [t]);
  const requirements = useMemo(() => getPasswordRequirements(t), [t]);

  const {
    register,
    handleSubmit,
    setError,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ResetPasswordFormValues>({
    resolver: zodResolver(schema),
    defaultValues: { password: '', confirmPassword: '' },
  });
  const passwordValue = watch('password') ?? '';
  const passwordState = passwordRequirementState(passwordValue);
  const onPage = useOnPage();

  const onSubmit = handleSubmit(async (values) => {
    setApiError(null);
    setTraceId(undefined);
    try {
      await authApi.resetPassword({ token, newPassword: values.password });
      if (isAnotherSignedIn()) return;
      authSession.destroyLocalSession();
      showSuccess(t('auth:resetPassword.success'));
      navigate('/login?passwordReset=success', { replace: true });
    } catch (error) {
      if (isAnotherSignedIn()) return;
      if (isParkioApiError(error) && error.code === 'INVALID_RESET_TOKEN') {
        setLinkRefused(true);
        return;
      }
      if (isParkioApiError(error) && error.code === 'PASSWORD_UNCHANGED') {
        // D-P22: the account's current password. The user's to fix, under the field: no diagnostic id.
        // A link gives this answer a few times only, then the reset answers as for a used link.
        setError('password', { message: t('errors:code.PASSWORD_UNCHANGED') }, { shouldFocus: true });
        return;
      }
      if (isParkioApiError(error) && error.code === 'WEAK_PASSWORD') {
        // The user's to fix, under the field it concerns: no diagnostic id.
        setError('password', { message: t('validation:password.weak') }, { shouldFocus: true });
        return;
      }
      const friendly = describeAuthError(error, t('errors:auth.resetPasswordFailed'), t, {
        timeoutMessage: t('errors:auth.timedOutPasswordMayChange'),
      });
      setApiError(friendly.message);
      setTraceId(friendly.traceId);
      if (!onPage.current) showError(friendly.message);
      friendly.fieldErrors?.forEach((fe) => {
        if (fe.field === 'newPassword' || fe.field === 'password') {
          setError('password', { message: fe.message });
        }
      });
    }
  });

  // A link without a token, or one the server refused (on load, or at the reset itself).
  if (!token || refused) {
    return (
      <AuthSplitLayout
        title={t('auth:resetPassword.linkUnusableTitle')}
        subtitle={t(refused ? 'auth:resetPassword.linkRefused' : 'auth:resetPassword.missingToken')}
      >
        <Link
          to="/forgot-password"
          className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-primary px-lg py-sm text-label-md font-semibold text-on-primary"
        >
          {t('auth:resetPassword.requestNewLink')}
        </Link>
      </AuthSplitLayout>
    );
  }

  if (checkingLink) {
    return (
      <AuthSplitLayout title={t('auth:resetPassword.title')} subtitle={t('auth:resetPassword.subtitle')}>
        <p className="m-0 flex items-center gap-sm text-body-md text-on-surface-variant" role="status">
          <Icon name="progress_activity" className="animate-spin text-[1.125rem] leading-none text-primary" />
          {t('auth:resetPassword.checkingLink')}
        </p>
      </AuthSplitLayout>
    );
  }

  return (
    <AuthSplitLayout
      title={t('auth:resetPassword.title')}
      subtitle={t('auth:resetPassword.subtitle')}
    >
      <form onSubmit={onSubmit} noValidate className="flex flex-col gap-md">
        <PasswordInput
          label={t('auth:resetPassword.password')}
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
                {met
                  ? t('auth:resetPassword.requirementMet')
                  : t('auth:resetPassword.requirementNeeded')}{' '}
                {requirement.label}
              </li>
            );
          })}
        </ul>
        <PasswordInput
          label={t('auth:resetPassword.confirmPassword')}
          autoComplete="new-password"
          error={errors.confirmPassword?.message}
          {...register('confirmPassword')}
        />

        {apiError ? <ErrorMessage message={apiError} traceId={traceId} /> : null}

        <Button type="submit" busy={isSubmitting} className="w-full">
          {isSubmitting ? t('auth:resetPassword.submitting') : t('auth:resetPassword.submit')}
          {isSubmitting ? null : <Icon name="lock_reset" className="text-[1.125rem] leading-none" />}
        </Button>
      </form>

      <p className="m-0 mt-md text-center text-body-md text-on-surface-variant">
        {t('auth:resetPassword.needFreshLink')}{' '}
        <Link to="/forgot-password" className="font-semibold text-primary hover:underline">
          {t('auth:resetPassword.requestNewLink')}
        </Link>
      </p>
    </AuthSplitLayout>
  );
}
