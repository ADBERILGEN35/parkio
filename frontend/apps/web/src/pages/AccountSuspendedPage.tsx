import { Button, Icon, Surface } from '@parkio/ui';
import { useEffect, useState } from 'react';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { useTranslation } from 'react-i18next';
import { performLogout } from '@/auth/logout';

/**
 * Shown (outside the router) whenever the backend reports
 * 403 ACCOUNT_NOT_ACTIVE. No retries — only sign-out is available.
 */
export function AccountSuspendedPage() {
  const { authSession } = useAppRuntime();
  const { t, i18n } = useTranslation(['auth', 'common']);
  const [signingOut, setSigningOut] = useState(false);

  // This page replaces whatever route was asked for, so the tab must not keep that route's title.
  // The route's own title is set in the same commit, by an effect that runs after this one: the
  // microtask lets this title win.
  useEffect(() => {
    const previous = document.title;
    let active = true;
    const applyTitle = () => {
      queueMicrotask(() => {
        if (active) document.title = t('auth:suspended.documentTitle');
      });
    };
    applyTitle();
    i18n.on('languageChanged', applyTitle);
    return () => {
      active = false;
      i18n.off('languageChanged', applyTitle);
      document.title = previous;
    };
  }, [t, i18n]);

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
        <span className="mx-auto mb-md flex h-16 w-16 items-center justify-center rounded-full bg-error-container/50 text-error">
          <Icon name="block" className="text-[32px] leading-none" />
        </span>
        <h1 className="m-0 text-headline-md text-on-surface">{t('auth:suspended.title')}</h1>
        <p className="m-0 mt-sm text-body-md text-on-surface-variant">{t('auth:suspended.body')}</p>
        <div className="mt-lg flex justify-center">
          <Button onClick={onSignOut} disabled={signingOut}>
            <Icon name="logout" className="text-[16px] leading-none" />
            {signingOut ? t('auth:suspended.signingOut') : t('auth:suspended.signOut')}
          </Button>
        </div>
      </Surface>
    </main>
  );
}
