import { Icon } from '@parkio/ui';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

function getOnlineState() {
  if (typeof navigator === 'undefined') return true;
  return navigator.onLine;
}

export function OfflineBanner() {
  const { t } = useTranslation('common');
  const [online, setOnline] = useState(getOnlineState);

  useEffect(() => {
    const update = () => setOnline(getOnlineState());
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    update();
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);

  // While it shows, the space it takes at the top is published as --parkio-offline-inset: on a
  // phone the page content and the map's control row start below it, so it covers no control.
  const bannerRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const banner = bannerRef.current;
    if (online || !banner) return;
    const root = document.documentElement;
    const publish = () =>
      root.style.setProperty('--parkio-offline-inset', `${Math.ceil(banner.getBoundingClientRect().bottom)}px`);
    publish();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(publish);
    observer?.observe(banner);
    return () => {
      observer?.disconnect();
      root.style.removeProperty('--parkio-offline-inset');
    };
  }, [online]);

  if (online) return null;

  return (
    // It informs only: it takes no clicks, and on desktop it sits below the fixed header, so the
    // pages that are already loaded stay reachable from the menu.
    <div
      role="status"
      aria-live="polite"
      ref={bannerRef}
      data-testid="offline-banner"
      className="pointer-events-none fixed inset-x-0 top-0 z-[2000] flex justify-center px-sm pt-sm md:top-[var(--parkio-desktop-nav-height)]"
    >
      <div className="glass-panel flex max-w-lg items-center gap-sm rounded-full px-md py-sm text-label-sm font-medium text-on-surface shadow-lg">
        <Icon name="wifi_off" className="text-[1.125rem] leading-none text-warning" />
        {t('offline.banner')}
      </div>
    </div>
  );
}
