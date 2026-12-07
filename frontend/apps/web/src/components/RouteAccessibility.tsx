import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router-dom';
import { getRouteDocumentTitleKey } from '@/routing/route-manifest';
import {
  noteAnalyticsInteraction,
  setAnalyticsFocused,
  setAnalyticsForeground,
  trackScreenViewed,
} from '@/services/productAnalytics';
import { focusRouteTarget, stopFollowingRouteFocus } from './routeFocus';

/**
 * Sets a locale-aware `document.title` from the current route and keeps it
 * in sync when i18n language changes. Also drives Y04 screen_viewed + active-time.
 */
export function RouteAccessibility() {
  const location = useLocation();
  const { t, i18n } = useTranslation('common');

  useEffect(() => {
    const applyTitle = () => {
      document.title = t(getRouteDocumentTitleKey(location.pathname));
    };
    applyTitle();
    i18n.on('languageChanged', applyTitle);
    return () => {
      i18n.off('languageChanged', applyTitle);
    };
  }, [location.pathname, t, i18n]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(focusRouteTarget);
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
