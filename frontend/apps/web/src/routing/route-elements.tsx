import { ProfileSkeleton } from '@parkio/ui';
import {
  createElement,
  lazy,
  useEffect,
  useState,
  type ComponentType,
  type ReactElement,
} from 'react';
import { Outlet } from 'react-router-dom';
import { usePublicAuthState } from '@/auth/usePublicAuthState';
import { RouteFallback } from '@/components/RouteFallback';
import { AppShell } from '@/components/shell/AppShell';
import { loadStaffCatalogues } from '@/i18n/catalogueBackend';
import { importAgain } from '@/lib/importAgain';
import { AccountPreparingPage } from '@/pages/AccountPreparingPage';
import { AccountSuspendedPage } from '@/pages/AccountSuspendedPage';
import { PrivacyPage, TermsPage } from '@/pages/LegalPage';
import { AuthPageRestoring } from '@/pages/auth/AuthPageRestoring';
import { NotFoundPage } from '@/pages/NotFoundPage';
import {
  ROUTE_COMPONENT_KEYS,
  type RouteComponentKey,
  type RouteFallbackPolicy,
} from './route-manifest';
import { RoutePolicyBoundary } from './RoutePolicyBoundary';
import { RuntimeRouteRoot } from './RuntimeRouteRoot';

interface RouteElementRegistration {
  readonly eagerComponent?: ComponentType;
  /** Suspends until its page module is loaded, unless it was loaded before. */
  readonly lazyComponent?: ComponentType;
  /**
   * Starts loading the page module; a failed load is tried again by the next render or preload.
   * Resolves once the load has ended, also when it failed.
   */
  readonly preload?: () => Promise<void>;
}

function eager(component: ComponentType): RouteElementRegistration {
  return Object.freeze({ eagerComponent: component });
}

/**
 * A page whose module loads on demand. A module that has already arrived (preloaded with the
 * start-up files or on the visitor's intent) renders at once: no fallback is committed, so React
 * does not hold the page back for its fallback throttle and the page's queries start in the same
 * commit. Otherwise it is an ordinary React.lazy page, or, with `waiting`, one that shows that
 * element itself until the module is there: React's throttle then never holds it back. `useWaiting`
 * is for a page that begins with the same waiting state: the element stays until that is over too, so
 * that it is not replaced by its copy, which would move the focus and be read out again.
 */
export function lazyComponent(
  loader: () => Promise<{ default: ComponentType }>,
  waiting?: ReactElement,
  useWaiting: () => boolean = () => false,
): RouteElementRegistration {
  let loaded: ComponentType | undefined;
  let pending: Promise<ComponentType> | undefined;
  const load = () => {
    pending ??= loader().then(
      (module) => (loaded = module.default),
      (error: unknown) => {
        pending = undefined;
        throw error;
      },
    );
    return pending;
  };
  const LazyPage = lazy(() => load().then((component) => ({ default: component })));
  function LazyRoute(props: object) {
    // Chosen once per mount: switching from LazyPage to the module would remount the page.
    const [component] = useState(() => loaded ?? LazyPage);
    return createElement(component, props);
  }
  function WaitingRoute() {
    const [page, setPage] = useState<{ component?: ComponentType; error?: unknown }>({ component: loaded });
    const arrived = page.component !== undefined;
    const [atOnce] = useState(arrived);
    const pageWaits = useWaiting();
    useEffect(() => {
      if (arrived) return undefined;
      let mounted = true;
      load().then(
        (component) => mounted && setPage({ component }),
        (error: unknown) => mounted && setPage({ error }),
      );
      return () => {
        mounted = false;
      };
    }, [arrived]);
    if ('error' in page) throw page.error;
    return page.component && (atOnce || !pageWaits) ? createElement(page.component) : waiting;
  }
  return Object.freeze({
    lazyComponent: waiting ? WaitingRoute : LazyRoute,
    // A failure here is not the visitor's: the render that needs the page reports it.
    preload: () =>
      load().then(
        () => undefined,
        () => undefined,
      ),
  });
}

type AuthPages = typeof import('@/pages/authPages');

let authPages: Promise<AuthPages> | undefined;

/** One request for all six pages: a second copy of the file would not know the first one's draft. */
function loadAuthPages(): Promise<AuthPages> {
  authPages ??= importAgain(() => import('@/pages/authPages')).catch((error: unknown) => {
    authPages = undefined;
    throw error;
  });
  return authPages;
}

const authPageWaiting = <AuthPageRestoring />;

function authPage(name: keyof AuthPages, useWaiting?: () => boolean): RouteElementRegistration {
  return lazyComponent(
    () => loadAuthPages().then((pages) => ({ default: pages[name] })),
    authPageWaiting,
    useWaiting,
  );
}

/** Login and registration show the same waiting state while the session is restored (D-D6). */
const useRestoring = () => usePublicAuthState() === 'restoring';

/** A staff page: its module and the staff catalogues arrive before it renders. */
function staffPage(
  loader: () => Promise<{ default: ComponentType }>,
): RouteElementRegistration {
  return lazyComponent(() =>
    Promise.all([loader(), loadStaffCatalogues()]).then(([module]) => module),
  );
}

const adminShell = staffPage(() =>
  import('@/pages/admin/AdminShell').then((module) => ({
    default: module.AdminShell,
  })),
);

/** An administration page; the shell around it starts loading at the same time. */
function adminPage(
  loader: () => Promise<{ default: ComponentType }>,
): RouteElementRegistration {
  return staffPage(() => {
    adminShell.preload?.();
    return loader();
  });
}

function RouteGroupOutlet() {
  return <Outlet />;
}

const PrivilegedRouteGroupOutlet = RouteGroupOutlet.bind(null);
const AdministratorRouteGroupOutlet = RouteGroupOutlet.bind(null);

function createProfileRouteFallback(): ReactElement {
  return (
    <div className="mx-auto w-full max-w-5xl px-md py-lg text-on-background md:px-xl">
      <header className="mb-lg">
        <p className="m-0 flex items-center gap-xs text-label-md font-semibold uppercase tracking-wider text-primary">
          …
        </p>
        <h1 className="m-0 mt-sm text-headline-lg-mobile text-on-surface md:text-headline-lg">
          …
        </h1>
      </header>
      <ProfileSkeleton />
    </div>
  );
}

export const ROUTE_ELEMENT_REGISTRY: Readonly<
  Record<RouteComponentKey, RouteElementRegistration>
> = Object.freeze({
  [ROUTE_COMPONENT_KEYS.ROUTE_ACCESSIBILITY]: eager(RuntimeRouteRoot),
  [ROUTE_COMPONENT_KEYS.LOGIN_PAGE]: authPage('LoginPage', useRestoring),
  [ROUTE_COMPONENT_KEYS.REGISTER_PAGE]: authPage('RegisterPage', useRestoring),
  [ROUTE_COMPONENT_KEYS.FORGOT_PASSWORD_PAGE]: authPage('ForgotPasswordPage'),
  [ROUTE_COMPONENT_KEYS.RESET_PASSWORD_PAGE]: authPage('ResetPasswordPage'),
  [ROUTE_COMPONENT_KEYS.CHECK_EMAIL_PAGE]: authPage('CheckEmailPage'),
  [ROUTE_COMPONENT_KEYS.VERIFY_EMAIL_PAGE]: authPage('VerifyEmailPage'),
  [ROUTE_COMPONENT_KEYS.TERMS_PAGE]: eager(TermsPage),
  [ROUTE_COMPONENT_KEYS.PRIVACY_PAGE]: eager(PrivacyPage),
  [ROUTE_COMPONENT_KEYS.PUBLIC_EXPLORE_PAGE]: lazyComponent(() =>
    import('@/pages/PublicExplorePage').then((module) => ({
      default: module.PublicExplorePage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.PROTECTED_BOUNDARY]: eager(RoutePolicyBoundary),
  [ROUTE_COMPONENT_KEYS.REDIRECT]: Object.freeze({}),
  [ROUTE_COMPONENT_KEYS.ACCOUNT_PREPARING_PAGE]: eager(AccountPreparingPage),
  [ROUTE_COMPONENT_KEYS.ACCOUNT_SUSPENDED_PAGE]: eager(AccountSuspendedPage),
  [ROUTE_COMPONENT_KEYS.APPLICATION_SHELL]: eager(AppShell),
  [ROUTE_COMPONENT_KEYS.MAP_PAGE]: lazyComponent(() =>
    import('@/pages/MapPage').then((module) => ({
      default: module.MapPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.SPOT_DETAIL_PAGE]: lazyComponent(() =>
    import('@/pages/SpotDetailPage').then((module) => ({
      default: module.SpotDetailPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.FACILITY_DETAIL_PAGE]: lazyComponent(() =>
    import('@/pages/MunicipalFacilityDetailPage').then((module) => ({
      default: module.MunicipalFacilityDetailPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.MY_SPOTS_PAGE]: lazyComponent(() =>
    import('@/pages/MySpotsPage').then((module) => ({
      default: module.MySpotsPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.UPLOAD_PAGE]: lazyComponent(() =>
    import('@/pages/UploadPage').then((module) => ({
      default: module.UploadPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.PROFILE_PAGE]: lazyComponent(() =>
    import('@/pages/ProfilePage').then((module) => ({
      default: module.ProfilePage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.REPORTS_PAGE]: lazyComponent(() =>
    import('@/pages/ReportsPage').then((module) => ({
      default: module.ReportsPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.NOTIFICATIONS_PAGE]: lazyComponent(() =>
    import('@/pages/NotificationsPage').then((module) => ({
      default: module.NotificationsPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.GAMIFICATION_PAGE]: lazyComponent(() =>
    import('@/pages/GamificationPage').then((module) => ({
      default: module.GamificationPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.LEADERBOARD_PAGE]: lazyComponent(() =>
    import('@/pages/LeaderboardPage').then((module) => ({
      default: module.LeaderboardPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.PRIVILEGED_BOUNDARY]: eager(
    PrivilegedRouteGroupOutlet,
  ),
  [ROUTE_COMPONENT_KEYS.MODERATION_PAGE]: staffPage(() =>
    import('@/pages/ModerationPage').then((module) => ({
      default: module.ModerationPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_BOUNDARY]: eager(
    AdministratorRouteGroupOutlet,
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_SHELL]: adminShell,
  [ROUTE_COMPONENT_KEYS.ADMIN_DASHBOARD_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminDashboardPage').then((module) => ({
      default: module.AdminDashboardPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_USERS_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminUsersPage').then((module) => ({
      default: module.AdminUsersPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_USER_DETAIL_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminUserDetailPage').then((module) => ({
      default: module.AdminUserDetailPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_WAITLIST_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminWaitlistPage').then((module) => ({
      default: module.AdminWaitlistPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_SECURITY_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminSecurityPage').then((module) => ({
      default: module.AdminSecurityPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ANALYTICS_PAGE]: adminPage(() =>
    import('@/pages/AnalyticsPage').then((module) => ({
      default: module.AnalyticsPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_AUDIT_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminAuditPage').then((module) => ({
      default: module.AdminAuditPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.ADMIN_SYSTEM_PAGE]: adminPage(() =>
    import('@/pages/admin/AdminSystemPage').then((module) => ({
      default: module.AdminSystemPage,
    })),
  ),
  [ROUTE_COMPONENT_KEYS.NOT_FOUND_PAGE]: eager(NotFoundPage),
});

export const ROUTE_FALLBACK_REGISTRY: Readonly<
  Record<RouteFallbackPolicy, ReactElement | null>
> = Object.freeze({
  none: null,
  shared: <RouteFallback />,
  auth: authPageWaiting,
  profile: createProfileRouteFallback(),
});
