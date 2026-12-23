import { SUPPORT_CONTACT_EMAIL } from '@parkio/types';
import { Button, Icon, LoadingState, Surface } from '@parkio/ui';
import { Component, Suspense, lazy, useState, type ReactNode } from 'react';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { useTranslation } from 'react-i18next';
import { performLogout } from '@/auth/logout';
import { isChunkLoadError } from '@/lib/chunkReload';
import { importNamed } from '@/lib/importAgain';

// The appeal is only for a suspended account: its file is loaded when this page shows, so the
// start-up bundle carries only this page.
const SuspendedAppeal = lazy(() =>
  importNamed(() => import('@/features/appeals/SuspendedAppeal'), 'SuspendedAppeal').then(
    (component) => ({ default: component }),
  ),
);

type AppealFileBoundaryProps = { children: ReactNode; fallback: ReactNode };

/**
 * When the appeal's file cannot be loaded (a deploy since the page loaded, a dropped connection),
 * the page keeps its text, the contact address and the sign-out, and offers the reload: React keeps
 * the failure, and a file that a release replaced is never served again. Any other error goes on up.
 */
class AppealFileBoundary extends Component<AppealFileBoundaryProps, { failed: boolean; error?: unknown }> {
  constructor(props: AppealFileBoundaryProps) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError(error: unknown) {
    return { failed: true, error };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    if (!isChunkLoadError(this.state.error)) throw this.state.error;
    return this.props.fallback;
  }
}

/**
 * Shown (outside the router) whenever the backend reports 403 ACCOUNT_NOT_ACTIVE: what happened, the
 * decision and its appeal behind the password, the contact address, and sign-out.
 */
export function AccountSuspendedPage() {
  const { authSession } = useAppRuntime();
  const { t } = useTranslation(['auth', 'common']);
  const [signingOut, setSigningOut] = useState(false);

  const onSignOut = async () => {
    setSigningOut(true);
    try {
      await performLogout(authSession);
    } finally {
      setSigningOut(false);
    }
  };

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-lg bg-background px-md py-xl text-on-background">
      <Surface level="card" className="w-full max-w-lg p-lg">
        <div className="text-center">
          <span className="mx-auto mb-md flex h-16 w-16 items-center justify-center rounded-full bg-error-container/50 text-error">
            <Icon name="block" className="text-[2rem] leading-none" />
          </span>
          <h1 className="m-0 text-headline-md text-on-surface">{t('auth:suspended.title')}</h1>
          <p className="m-0 mt-sm text-body-md text-on-surface-variant">{t('auth:suspended.body')}</p>
        </div>
        <div className="mt-lg">
          <AppealFileBoundary
            fallback={
              <div className="flex flex-col items-center gap-md text-center">
                <p role="alert" className="m-0 text-body-md text-on-surface">
                  {t('auth:suspended.appeal.fileFailed')}
                </p>
                <Button variant="secondary" onClick={() => window.location.reload()}>
                  <Icon name="refresh" className="text-[1rem] leading-none" />
                  {t('common:appUpdate.reload')}
                </Button>
              </div>
            }
          >
            <Suspense fallback={<LoadingState label={t('common:actions.loading')} />}>
              <SuspendedAppeal onSignIn={() => void onSignOut()} />
            </Suspense>
          </AppealFileBoundary>
        </div>
        <p className="m-0 mt-lg text-center text-body-sm text-on-surface-variant">
          {t('auth:suspended.contact')}{' '}
          <a
            href={`mailto:${SUPPORT_CONTACT_EMAIL}`}
            className="break-words font-semibold text-primary hover:underline"
          >
            {SUPPORT_CONTACT_EMAIL}
          </a>
        </p>
        <div className="mt-lg flex justify-center">
          <Button onClick={onSignOut} disabled={signingOut}>
            <Icon name="logout" className="text-[1rem] leading-none" />
            {signingOut ? t('auth:suspended.signingOut') : t('auth:suspended.signOut')}
          </Button>
        </div>
      </Surface>
    </main>
  );
}
