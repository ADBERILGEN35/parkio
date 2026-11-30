import { Button, Icon, Surface } from '@parkio/ui';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { performLogout } from '@/auth/logout';

/**
 * Shown on a protected route while the cold-start session restore waits for the server (#720):
 * the refresh failed transiently (offline, timeout, 5xx, 429), so the session may still be valid.
 * The auth session retries with backoff and when the browser is back online; the button retries
 * now. Signing out is the way out when the outage lasts.
 */
export function SessionRestorePendingPage() {
  const { authSession } = useAppRuntime();
  const { t } = useTranslation(['auth', 'common']);
  const [retrying, setRetrying] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  const onRetry = async () => {
    setRetrying(true);
    try {
      await authSession.retryRestore();
    } finally {
      setRetrying(false);
    }
  };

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
      <Surface level="card" className="w-full max-w-md p-lg text-center">
        <span className="mx-auto mb-md flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Icon name="cloud_sync" className="text-[32px] leading-none" />
        </span>
        <h1 className="m-0 text-headline-md text-on-surface">{t('auth:restorePending.title')}</h1>
        <p className="m-0 mt-sm text-body-md text-on-surface-variant">{t('auth:restorePending.body')}</p>
        <div className="mt-lg flex flex-wrap justify-center gap-sm">
          <Button onClick={onRetry} disabled={retrying || signingOut}>
            <Icon name="refresh" className="text-[16px] leading-none" />
            {retrying ? t('auth:restorePending.retrying') : t('common:actions.retry')}
          </Button>
          <Button variant="ghost" onClick={onSignOut} disabled={retrying || signingOut}>
            {signingOut ? t('auth:restorePending.signingOut') : t('common:actions.signOut')}
          </Button>
        </div>
      </Surface>
    </main>
  );
}
