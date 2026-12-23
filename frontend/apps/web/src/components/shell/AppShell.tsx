import type { ParkingSessionResponse } from '@parkio/types';
import { Suspense, lazy, type ComponentType, type MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation } from 'react-router-dom';
import { focusPageContent } from '@/components/routeFocus';
import { useHeldParkingSession } from '@/data/hooks/useHeldParkingSession';
import { importAgain } from '@/lib/importAgain';
import { DesktopNav } from './DesktopNav';
import { MobileNav } from './MobileNav';

// Only a driver with a running record downloads the bar, and has mostly done so on the map: it is part
// of the card's file, as a file of its own is so small that the build folds it into the start-up files.
// The bar is an extra: when its file cannot be loaded, the page goes on without it.
const ActiveParkingBar = lazy<ComponentType<{ session: ParkingSessionResponse }>>(() =>
  importAgain(() => import('@/components/parking/parkingOnDemand')).then(
    (module) => ({ default: module.ActiveParkingBar }),
    () => ({ default: () => null }),
  ),
);

/**
 * Persistent authenticated app shell — fixed desktop top nav, fixed mobile bottom
 * nav, and a scrollable (or full-bleed) main canvas via `<Outlet />`.
 * DESIGN_SYSTEM §2.7 app shell.
 */
export function AppShell() {
  const { t } = useTranslation('navigation');
  const { pathname } = useLocation();
  const parked = useHeldParkingSession();
  // Focus moves without a URL hash, which would add a history entry for the same page.
  const skipToContent = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    focusPageContent();
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background text-on-background">
      <a
        href="#main-content"
        onClick={skipToContent}
        className="sr-only focus:not-sr-only focus:fixed focus:left-md focus:top-md focus:z-[2100] focus:rounded-full focus:bg-primary focus:px-md focus:py-sm focus:text-label-md focus:text-on-primary focus:no-underline focus:shadow-deep"
      >
        {t('skipToContent')}
      </a>
      <DesktopNav />
      {/*
        Desktop fixed header is md+ only. Mobile must NOT reserve pt-16 for it —
        that caused the large blank strip above content pages in production.
        Bottom padding clears the fixed MobileNav (+ safe-area).
        The main region is the scroll container, so it takes focus: keyboard users can scroll pages
        that hold no focusable content.
        Positioned, so that `sr-only` parts of a page (which are absolute) scroll with it: they would
        make the document itself scroll, and the page slide up under the header.
      */}
      <main
        id="main-content"
        tabIndex={0}
        className="relative flex min-h-0 flex-1 flex-col overflow-y-auto pt-desktop-nav pb-mobile-nav focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary"
      >
        {/* The map shows the record in a card of its own. */}
        {parked && pathname !== '/map' ? (
          <Suspense fallback={null}>
            <ActiveParkingBar session={parked} />
          </Suspense>
        ) : null}
        <Outlet />
      </main>
      <MobileNav />
    </div>
  );
}
