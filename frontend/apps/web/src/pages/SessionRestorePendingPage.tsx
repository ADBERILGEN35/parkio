import { Button, Icon, Surface } from '@parkio/ui';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import { performLogout } from '@/auth/logout';
import { useAuthStore } from '@/auth/store';
import { focusRouteTarget } from '@/components/routeFocus';
import { ROUTE_IDS, getRoutePath } from '@/routing/route-manifest';

const BUSY_CLASSES = 'aria-disabled:cursor-not-allowed aria-disabled:opacity-60';

/**
 * Shown on a protected route while the cold-start session restore waits for the server (#720):
 * the refresh failed transiently (offline, timeout, 5xx, 429) or is slow, so the session may still
 * be valid. The auth session retries with backoff and when the browser is back online; the button
 * retries now. Signing out is the way out when the outage lasts.
 *
 * The page replaces the loading skeleton without a route change, so it takes focus itself, and a
 * status region says what a retry does. Busy buttons are aria-disabled, not disabled, so the
 * focused one keeps focus. When the page goes (the session is back, or the visitor signed out),
 * focus moves on to the main content of what replaces it.
 *
 * At the app root it also offers public Explore: the visitor may have no session at all, and an
 * outage must not keep them from the public product (#720).
 */
export function SessionRestorePendingPage({ exploreLink = false }: { readonly exploreLink?: boolean }) {
  const { authSession } = useAppRuntime();
  const { t } = useTranslation(['auth', 'common']);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState<'retrying' | 'signingOut' | null>(null);
  const [retryFailed, setRetryFailed] = useState(false);
  // Only slow so far: nothing has failed, so the page does not say the server is out of reach.
  const restoreFailed = useAuthStore((s) => s.restoreFailed);

  useEffect(() => {
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      // The focused control goes with the page, so focus would fall back to <body>.
      window.requestAnimationFrame(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          focusRouteTarget();
        }
      });
    };
  }, []);

  const onRetry = async () => {
    if (busy) return;
    setBusy('retrying');
    setRetryFailed(false);
    try {
      // Still waiting afterwards means the server is still out of reach.
      setRetryFailed((await authSession.retryRestore()) === 'bootstrapping');
    } finally {
      setBusy(null);
    }
  };

  const onSignOut = async () => {
    if (busy) return;
    setBusy('signingOut');
    try {
      await performLogout(authSession);
    } finally {
      setBusy(null);
    }
  };

  let status = '';
  if (busy === 'retrying') {
    status = t('auth:restorePending.retrying');
  } else if (retryFailed) {
    status = t('auth:restorePending.retryFailed');
  }

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-lg bg-background px-md py-xl text-on-background">
      <Surface level="card" className="w-full max-w-md p-lg text-center">
        <span className="mx-auto mb-md flex h-16 w-16 items-center justify-center rounded-full bg-primary/10 text-primary">
          <Icon name="cloud_sync" className="text-[32px] leading-none" />
        </span>
        <h1
          ref={headingRef}
          tabIndex={-1}
          data-route-focus
          className="m-0 text-headline-md text-on-surface focus:outline-none"
        >
          {t('auth:restorePending.title')}
        </h1>
        <p className="m-0 mt-sm text-body-md text-on-surface-variant">{t(restoreFailed ? 'auth:restorePending.body' : 'auth:restorePending.slowBody')}</p>
        <p role="status" className="m-0 mt-sm min-h-[1.5rem] text-body-md text-on-surface">
          {status}
        </p>
        <div className="mt-lg flex flex-wrap justify-center gap-sm">
          <Button onClick={onRetry} aria-disabled={busy !== null || undefined} className={BUSY_CLASSES}>
            <Icon name="refresh" className="text-[16px] leading-none" />
            {busy === 'retrying' ? t('auth:restorePending.retrying') : t('common:actions.retry')}
          </Button>
          <Button
            variant="ghost"
            onClick={onSignOut}
            aria-disabled={busy !== null || undefined}
            className={BUSY_CLASSES}
          >
            {busy === 'signingOut' ? t('auth:restorePending.signingOut') : t('common:actions.signOut')}
          </Button>
        </div>
        {exploreLink ? (
          <p className="m-0 mt-md text-body-md">
            <Link
              to={getRoutePath(ROUTE_IDS.PUBLIC_EXPLORE)}
              className="font-semibold text-primary hover:underline"
            >
              {t('auth:login.exploreWithoutAccount')}
            </Link>
          </p>
        ) : null}
      </Surface>
    </main>
  );
}
