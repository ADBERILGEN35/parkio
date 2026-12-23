import { Icon, cn } from '@parkio/ui';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, type FocusEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { useAuthStore } from '@/auth/store';
import { unreadNotificationCountQueryOptions } from '@/data/query-options/notifications';
import { ROUTE_IDS } from '@/routing/route-manifest';
import { getPrimaryNav, getSecondaryNav, getStaffNavItems } from './navConfig';
import { UnreadBadge } from './UnreadBadge';

/**
 * The open "More" menu is a history entry of its own (same URL, this key in its state), so the
 * browser's Back button closes the menu instead of leaving the page under it.
 */
const MORE_MENU_STATE_KEY = 'parkioMobileMoreMenu';
/** Differs per page load: an entry restored by a reload does not reopen the menu. */
const MORE_MENU_LOAD_ID = `${Date.now()}`;

function stateRecord(state: unknown): Record<string, unknown> {
  return typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
}

/** Fixed bottom tab bar — DESIGN_SYSTEM §2.1 BottomNavBar (mobile). */
export function MobileNav() {
  const { t } = useTranslation('navigation');
  const roles = useAuthStore((s) => s.roles);
  const location = useLocation();
  const navigate = useNavigate();
  const sdk = useParkioSdk();
  const unreadCount = useQuery(unreadNotificationCountQueryOptions(sdk));
  const primaryNav = getPrimaryNav(t);
  const secondaryNav = getSecondaryNav(t);
  const staffNav = getStaffNavItems(roles, t);
  const moreOpen = stateRecord(location.state)[MORE_MENU_STATE_KEY] === MORE_MENU_LOAD_ID;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLElement>(null);
  const unreadInMore =
    secondaryNav.some((item) => item.id === ROUTE_IDS.NOTIFICATIONS) &&
    unreadCount.isSuccess &&
    unreadCount.data > 0;

  const openMenu = () => {
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { state: { ...stateRecord(location.state), [MORE_MENU_STATE_KEY]: MORE_MENU_LOAD_ID } },
    );
  };
  // A tap on the backdrop can blur the menu and then click: close once, not go back twice.
  const closingRef = useRef(false);
  useEffect(() => {
    closingRef.current = false;
  }, [moreOpen]);
  const closeMenu = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    navigate(-1);
  }, [navigate]);

  useEffect(() => {
    if (!moreOpen) return;
    menuRef.current?.querySelector<HTMLElement>('a[href]')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeMenu();
      triggerRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [moreOpen, closeMenu]);

  /**
   * Focus that leaves the menu and the tab bar for the page closes the menu. Focus on a tab of the bar
   * does not: the tab's own navigation replaces the menu's history entry, and going back here as well
   * would race it. Nor does a dialog that opens over the menu, such as the unsaved-changes prompt of a
   * menu link: that link's navigation still has to replace the menu's history entry.
   */
  const onFocusLeave = (event: FocusEvent) => {
    const next = event.relatedTarget;
    if (!moreOpen || !(next instanceof Element)) return;
    if (menuRef.current?.contains(next) || barRef.current?.contains(next)) return;
    if (next.closest('[role="dialog"], [role="alertdialog"]')) return;
    closeMenu();
  };

  return (
    <>
      <nav
        ref={barRef}
        aria-label={t('primaryAria')}
        onBlur={onFocusLeave}
        className="fixed inset-x-0 bottom-0 z-50 flex h-[var(--parkio-mobile-nav-height)] items-center justify-around border-t border-outline-variant/20 bg-surface/70 px-xs pb-safe shadow-nav-up backdrop-blur-xl md:hidden"
      >
        {primaryNav.map((item) => (
          <MobileTab
            key={item.to}
            to={item.to}
            icon={item.icon}
            label={item.label}
            replaceMenuEntry={moreOpen}
          />
        ))}
        <button
          ref={triggerRef}
          type="button"
          aria-expanded={moreOpen}
          aria-controls="mobile-nav-more"
          onClick={moreOpen ? closeMenu : openMenu}
          className={cn(
            'flex min-h-[44px] flex-col items-center justify-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-[4px] text-label-sm tight:px-[3px] tight:text-tab transition-all duration-fast motion-safe:active:scale-90',
            moreOpen
              ? 'bg-primary-container text-on-primary-container'
              : 'text-on-surface-variant',
          )}
        >
          <span className="relative">
            <Icon name="more_horiz" filled={moreOpen} className="text-[min(1.375rem,22px)] leading-none" />
            {unreadInMore ? (
              <span
                aria-hidden="true"
                data-testid="more-unread-dot"
                className="absolute -right-0.5 top-0 h-[min(0.5rem,8px)] w-[min(0.5rem,8px)] rounded-full bg-error ring-2 ring-surface"
              />
            ) : null}
          </span>
          <span>{t('more')}</span>
          {unreadInMore ? <span className="sr-only">{t('moreUnread')}</span> : null}
        </button>
      </nav>

      {moreOpen ? (
        // After its trigger in the reading order; a landmark of its own, as the page behind is covered.
        <nav aria-label={t('more')} className="md:hidden">
          <div
            ref={menuRef}
            id="mobile-nav-more"
            onBlur={onFocusLeave}
            className="fixed inset-x-0 bottom-[var(--parkio-mobile-nav-offset)] z-50 mx-container-margin mb-sm max-h-[calc(100dvh-var(--parkio-mobile-nav-offset)-1rem)] animate-fade-in-up overflow-y-auto rounded-2xl border border-outline-variant/20 bg-surface-container-lowest p-md tight:mx-sm tight:p-sm shadow-deep"
          >
            <p
              aria-hidden="true"
              className="m-0 mb-sm text-label-sm font-semibold uppercase tracking-wider text-on-surface-variant"
            >
              {t('more')}
            </p>
            <div className="flex flex-col gap-xs">
              {secondaryNav.map((item) => (
                <MoreLink key={item.to} to={item.to} icon={item.icon}>
                  {item.label}
                  {item.id === ROUTE_IDS.NOTIFICATIONS ? (
                    <UnreadBadge className="ml-auto" />
                  ) : null}
                </MoreLink>
              ))}
              {staffNav.map((item) => (
                <MoreLink key={item.to} to={item.to} icon={item.icon}>
                  {item.label}
                </MoreLink>
              ))}
            </div>
          </div>
          {/* Pointer users close the menu by tapping outside; keyboard users have Escape and the trigger. */}
          <button
            type="button"
            tabIndex={-1}
            aria-label={t('closeMenu')}
            className="fixed inset-0 z-40 bg-inverse-surface/20"
            onClick={closeMenu}
          />
        </nav>
      ) : null}
    </>
  );
}

/** While the menu is open a tab replaces its history entry, as a menu item does. */
function MobileTab({
  to,
  icon,
  label,
  replaceMenuEntry,
}: {
  to: string;
  icon: string;
  label: string;
  replaceMenuEntry: boolean;
}) {
  return (
    <NavLink
      to={to}
      replace={replaceMenuEntry}
      className={({ isActive }) =>
        cn(
          'flex min-h-[44px] flex-col items-center justify-center gap-0.5 whitespace-nowrap rounded-full px-1.5 py-[4px] text-label-sm tight:px-[3px] tight:text-tab no-underline transition-all duration-fast motion-safe:active:scale-90',
          isActive
            ? 'bg-primary-container text-on-primary-container'
            : 'text-on-surface-variant',
        )
      }
    >
      {({ isActive }) => (
        <>
          <Icon name={icon} filled={isActive} className="text-[min(1.375rem,22px)] leading-none" />
          <span>{label}</span>
        </>
      )}
    </NavLink>
  );
}

/** Replaces the open menu's history entry, so Back from the chosen page does not reopen the menu. */
function MoreLink({ to, icon, children }: { to: string; icon: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      replace
      className="flex min-h-11 items-center gap-sm rounded-lg px-md py-sm text-body-md text-on-surface no-underline transition-colors hover:bg-surface-container"
    >
      <Icon name={icon} className="text-[1.25rem] leading-none text-on-surface-variant" />
      {children}
    </Link>
  );
}
