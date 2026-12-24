import { zodResolver } from '@hookform/resolvers/zod';
import { isParkioSdkError } from '@parkio/api-client';
import { accountDeletionTexts } from '@parkio/types';
import { passwordRequirementState, type ChangePasswordFormValues } from '@parkio/validation';
import { Button, Icon, SoftBadge } from '@parkio/ui';
import { useMemo, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { describeAuthError } from '@/api/error-messages';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { performLogout } from '@/auth/logout';
import { useAuthStore } from '@/auth/store';
import { PasswordInput } from '@/components/auth/PasswordInput';
import { SettingsSectionCard } from '@/components/product/SettingsSectionCard';
import { useAccountDeletionStatusQuery } from '@/data/hooks/useAccountDeletionStatusQuery';
import { useSignedInAccount } from '@/data/hooks/useAccountMutation';
import { useMyProfileQuery } from '@/data/hooks/useMeQueries';
import { enumLabel } from '@/lib/format';
import { tellSignedOutEverywhere } from '@/lib/shareDraft';
import {
  createChangePasswordSchema,
  getPasswordRequirements,
} from '@/lib/validation/localized-schemas';
import { showError, showSuccess, showWarning } from '@/lib/toast';
import { useOnPage } from '@/lib/useOnPage';
import { ROUTE_IDS, getRoutePath } from '@/routing/route-manifest';
import { accountStatusTone } from './accountVisuals';

/**
 * Account summary + settings: email, status and roles, the password change and
 * the sign-out actions. Identity comes from the auth session (so sign-out never
 * depends on a network call); the email falls back to the profile query.
 */
export function AccountCard() {
  const {
    authSession,
    sdk: { authApi },
  } = useAppRuntime();
  const { t, i18n } = useTranslation(['settings', 'common', 'validation', 'errors']);
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const roles = useAuthStore((s) => s.roles);
  const status = useAuthStore((s) => s.status);
  // Both requests below can be answered after a sign-out here and another account's sign-in. The page
  // then leaves that account alone: it ends no session, stays where it is and says nothing.
  const { isAnotherSignedIn, isStillSignedIn } = useSignedInAccount();
  const onPage = useOnPage();
  const [signingOut, setSigningOut] = useState(false);
  const [loggingOutAll, setLoggingOutAll] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const passwordSchema = useMemo(() => createChangePasswordSchema(t), [t]);
  const requirements = useMemo(() => getPasswordRequirements(t), [t]);

  // Best-effort enrichment only — already cached by ImpactHero, never blocks sign-out.
  const profile = useMyProfileQuery();
  const deletion = useAccountDeletionStatusQuery();
  const {
    register,
    handleSubmit,
    reset,
    watch,
    formState: { errors, isSubmitting },
  } = useForm<ChangePasswordFormValues>({
    resolver: zodResolver(passwordSchema),
    defaultValues: { currentPassword: '', password: '', confirmPassword: '' },
  });
  const passwordValue = watch('password') ?? '';
  const passwordState = passwordRequirementState(passwordValue);

  const onSignOut = async () => {
    setSigningOut(true);
    try {
      await performLogout(authSession);
      showSuccess(t('account.signedOut'));
      navigate('/login', { replace: true });
    } finally {
      setSigningOut(false);
    }
  };

  const onLogoutAll = async () => {
    if (!window.confirm(t('account.logoutAllConfirm'))) {
      return;
    }
    setLoggingOutAll(true);
    // Before the request: after a refusal this tab may hold no account any more, and could name none.
    if (user) tellSignedOutEverywhere(user.id);
    try {
      await authApi.logoutAll();
      if (isAnotherSignedIn()) return;
      authSession.destroyLocalSession();
      // Said once, like "Signed out.": a toast is not shown again on reload.
      showSuccess(t('account.signedOutAll'));
    } catch {
      if (isAnotherSignedIn()) return;
      showWarning(t('account.logoutAllOffline'));
      // This browser's refresh cookie is still valid: sign it out the way "Sign out" does, so the
      // cookie is revoked, or the next visit does not restore the session (#672). The tab signs out
      // at once; the revoke can wait for a refresh in any tab, so the page does not wait for it
      // (#752). The warning above is the only one: a failed revoke is retried on the next visit.
      void authSession.logout();
    } finally {
      setLoggingOutAll(false);
      if (!isAnotherSignedIn()) navigate('/login', { replace: true });
    }
  };

  const onChangePassword = handleSubmit(async (values) => {
    setPasswordError(null);
    setPasswordMessage(null);
    try {
      await authApi.changePassword({
        currentPassword: values.currentPassword,
        newPassword: values.password,
      });
      reset();
      if (isAnotherSignedIn()) return;
      setPasswordMessage(t('account.passwordChanged'));
      showSuccess(t('account.passwordChanged'));
      authSession.destroyLocalSession();
      navigate('/login', { replace: true });
    } catch (error) {
      if (isAnotherSignedIn()) return;
      // No answer arrived, so the change may have gone through: "try again" alone could lock the user out.
      const unanswered =
        isParkioSdkError(error) && (error.kind === 'timeout' || error.kind === 'network');
      const message = unanswered
        ? t('account.passwordOutcomeUnknown')
        : describeAuthError(error, t('account.passwordFailed'), t).message;
      setPasswordError(message);
      // The page takes the card away once the session has ended.
      if (!onPage.current || !isStillSignedIn()) showError(message);
    }
  });

  return (
    <SettingsSectionCard
      title={t('account.title')}
      icon="manage_accounts"
      description={t('account.description')}
    >
      <dl className="m-0 flex flex-col gap-md">
        <Row label={t('account.email')} value={user?.email ?? profile.data?.email ?? '—'} />
        <div className="flex flex-col gap-xs">
          <dt className="text-label-sm font-medium text-on-surface-variant">{t('account.status')}</dt>
          <dd className="m-0">
            {status ? (
              <SoftBadge tone={accountStatusTone(status)} icon="account_circle">
                {enumLabel(status, t)}
              </SoftBadge>
            ) : (
              <span className="text-body-md text-on-surface-variant">—</span>
            )}
          </dd>
        </div>
        <div className="flex flex-col gap-xs">
          <dt className="text-label-sm font-medium text-on-surface-variant">{t('account.roles')}</dt>
          <dd className="m-0 flex flex-wrap gap-xs">
            {roles.length > 0 ? (
              roles.map((role) => (
                <SoftBadge key={role} tone="primary" icon="badge">
                  {enumLabel(role, t)}
                </SoftBadge>
              ))
            ) : (
              <span className="text-body-md text-on-surface-variant">—</span>
            )}
          </dd>
        </div>
      </dl>

      <div className="mt-lg border-t border-outline-variant/30 pt-md">
        <form onSubmit={onChangePassword} className="mb-lg flex flex-col gap-sm">
          <h3 className="m-0 text-title-lg text-on-surface">{t('account.changePassword')}</h3>
          <p className="m-0 text-label-sm text-on-surface-variant">
            {t('account.changePasswordHelp')}
          </p>
          <PasswordInput
            label={t('account.currentPassword')}
            autoComplete="current-password"
            error={errors.currentPassword?.message}
            {...register('currentPassword')}
          />
          <PasswordInput
            label={t('account.newPassword')}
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
                  {met ? t('account.passwordMet') : t('account.passwordNeeded')} {requirement.label}
                </li>
              );
            })}
          </ul>
          <PasswordInput
            label={t('account.confirmPassword')}
            autoComplete="new-password"
            error={errors.confirmPassword?.message}
            {...register('confirmPassword')}
          />
          {passwordError ? (
            <p role="alert" className="m-0 text-label-sm text-error">
              {passwordError}
            </p>
          ) : null}
          {passwordMessage ? <p className="m-0 text-label-sm text-success">{passwordMessage}</p> : null}
          <div>
            <Button type="submit" busy={isSubmitting}>
              <Icon name="lock_reset" className="text-[1rem] leading-none" />
              {isSubmitting ? t('account.changing') : t('account.changePassword')}
            </Button>
          </div>
        </form>

        <div className="rounded-2xl bg-surface-container p-md">
          <h3 className="m-0 flex items-center gap-xs text-title-lg text-on-surface">
            <Icon name="shield_lock" className="text-[1.125rem] leading-none text-primary tight:hidden" />
            <span className="min-w-0">{t('account.sessionControls')}</span>
          </h3>
          <p className="m-0 mt-xs text-label-sm text-on-surface-variant">
            {t('account.sessionHelp')}
          </p>
          <div className="mt-md flex flex-wrap gap-sm">
            <Button type="button" variant="outline" onClick={onSignOut} disabled={loggingOutAll} busy={signingOut}>
              <Icon name="logout" className="text-[1rem] leading-none" />
              {signingOut ? t('account.signingOut') : t('actions.signOut', { ns: 'common' })}
            </Button>
            <Button
              type="button"
              variant="destructive-soft"
              onClick={onLogoutAll}
              disabled={signingOut}
              busy={loggingOutAll}
            >
              <Icon name="power_settings_new" className="text-[1rem] leading-none" />
              {loggingOutAll ? t('account.loggingOut') : t('account.logoutAll')}
            </Button>
          </div>
        </div>

        {/* Only once the server has said that it offers deletion. */}
        {deletion.data?.status ? (
          <Link
            to={getRoutePath(ROUTE_IDS.DELETE_ACCOUNT)}
            className="mt-md inline-flex min-h-11 items-center gap-xs text-label-md font-semibold text-error hover:underline"
          >
            <Icon name="delete" className="text-[1.125rem] leading-none" />
            {accountDeletionTexts(i18n.language === 'en' ? 'en' : 'tr').entry}
          </Link>
        ) : null}
      </div>
    </SettingsSectionCard>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-xs">
      <dt className="text-label-sm font-medium text-on-surface-variant">{label}</dt>
      <dd className="m-0 break-all text-body-md text-on-surface">{value}</dd>
    </div>
  );
}
