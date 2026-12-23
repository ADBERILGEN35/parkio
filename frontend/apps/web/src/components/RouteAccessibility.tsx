import { useCallback, useContext, useEffect, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router-dom';
import { AppRuntimeContext } from '@/app/AppRuntimeContext';
import type { AuthState } from '@/auth/store';
import { getRouteDocumentTitleKey } from '@/routing/route-manifest';
import {
  noteAnalyticsInteraction,
  setAnalyticsFocused,
  setAnalyticsForeground,
  trackScreenViewed,
} from '@/services/productAnalytics';
import { focusRouteTarget, isFocusLost, stopFollowingRouteFocus } from './routeFocus';

/**
 * Sets a locale-aware `document.title` from the current route and keeps it
 * in sync when i18n language changes. Also drives Y04 screen_viewed + active-time.
 */
function isSuspended(state: AuthState | undefined): boolean {
  return state?.lifecycle === 'account-restricted' && state.restriction === 'ACCOUNT_NOT_ACTIVE';
}

export function RouteAccessibility() {
  const location = useLocation();
  const { t, i18n } = useTranslation('common');
  // The suspended page replaces every route (RoutePolicyBoundary), so it names the tab on any path.
  const authStore = useContext(AppRuntimeContext)?.authStore;
  const subscribe = useCallback(
    (onChange: () => void) => authStore?.subscribe(onChange) ?? (() => undefined),
    [authStore],
  );
  const suspended = useSyncExternalStore(subscribe, () => isSuspended(authStore?.getState()));

  useEffect(() => {
    const applyTitle = () => {
      document.title = suspended
        ? t('auth:suspended.documentTitle')
        : t(getRouteDocumentTitleKey(location.pathname));
    };
    applyTitle();
    i18n.on('languageChanged', applyTitle);
    return () => {
      i18n.off('languageChanged', applyTitle);
    };
  }, [location.pathname, suspended, t, i18n]);

  useEffect(() => {
    const focusedBefore = document.activeElement;
    const frame = window.requestAnimationFrame(() => {
      // Someone who is quicker than this frame keeps the field they chose, and what they type goes there.
      // A heading that the app itself focused meanwhile is nobody's choice: the page may still be loading.
      const active = document.activeElement;
      if (!isFocusLost() && active !== focusedBefore && !active?.matches('.parkio-route-focus')) return;
      focusRouteTarget();
    });
    return () => {
      window.cancelAnimationFrame(frame);
      // The next page takes focus on its own; the one left behind stops following.
      stopFollowingRouteFocus();
    };
  }, [location.pathname]);

  useEffect(() => {
    // Pathname only — never search/hash (query canaries).
    trackScreenViewed(location.pathname);
  }, [location.pathname]);

  useEffect(() => {
    const onVisibility = () => {
      const visible = document.visibilityState === 'visible';
      setAnalyticsForeground(visible);
      if (visible) noteAnalyticsInteraction();
    };
    const onFocus = () => {
      setAnalyticsFocused(true);
      noteAnalyticsInteraction();
    };
    const onBlur = () => setAnalyticsFocused(false);
    const onInteraction = () => noteAnalyticsInteraction();

    setAnalyticsForeground(document.visibilityState === 'visible');
    setAnalyticsFocused(document.hasFocus());

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    window.addEventListener('pointerdown', onInteraction, { passive: true });
    window.addEventListener('keydown', onInteraction);

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pointerdown', onInteraction);
      window.removeEventListener('keydown', onInteraction);
    };
  }, []);

  return <Outlet />;
}
