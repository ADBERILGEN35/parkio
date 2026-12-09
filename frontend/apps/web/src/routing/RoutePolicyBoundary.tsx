import { hasAdminRole, hasPrivilegedRole } from '@parkio/types';
import { Card, PageShell } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import {
  Link,
  Navigate,
  Outlet,
  useLocation,
  useMatches,
  type UIMatch,
} from 'react-router-dom';
import {
  createSanitizedLoginReturnSearch,
  sanitizeInternalRedirect,
} from '@/auth/redirect';
import { useAuthStore } from '@/auth/store';
import { RouteFallback } from '@/components/RouteFallback';
import { AccountSuspendedPage } from '@/pages/AccountSuspendedPage';
import { SessionRestorePendingPage } from '@/pages/SessionRestorePendingPage';
import {
  AUTH_LIFECYCLE_DESTINATIONS,
  ROUTE_IDS,
  ROUTE_MANIFEST,
  getRoutePath,
  type RouteLifecyclePolicy,
  type RouteManifestEntry,
  type RouteRoleRequirement,
} from './route-manifest';

interface MatchedRoutePolicy {
  readonly lifecycle: RouteLifecyclePolicy;
  readonly role: RouteRoleRequirement;
}

function manifestEntryForMatch(
  match: UIMatch<unknown, unknown>,
): RouteManifestEntry | undefined {
  return ROUTE_MANIFEST.find((entry) => entry.id === match.id);
}

function matchedRoutePolicy(
  matches: readonly UIMatch<unknown, unknown>[],
): MatchedRoutePolicy {
  const entries = matches
    .map(manifestEntryForMatch)
    .filter((entry): entry is RouteManifestEntry => Boolean(entry))
    .reverse();

  return {
    lifecycle:
      entries.find((entry) => entry.lifecycle !== 'inherit')?.lifecycle ??
      'protected-entry',
    role:
      entries.find((entry) => entry.role !== 'inherit')?.role ?? 'none',
  };
}

function RoleDenied({
  requirement,
}: {
  readonly requirement: 'privileged' | 'admin';
}) {
  const { t } = useTranslation('common');

  return (
    <PageShell title={t('accessDenied.title')}>
      <Card title={t('accessDenied.forbidden')}>
        <p>
          {requirement === 'admin'
            ? t('accessDenied.adminRequired')
            : t('accessDenied.privilegedRequired')}
        </p>
        {/* This page stands in for the application shell, so it offers the way out itself. */}
        <Link
          to={getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.authenticatedDefault)}
          className="font-semibold text-primary hover:underline"
        >
          {t('accessDenied.goToMap')}
        </Link>
      </Card>
    </PageShell>
  );
}

/**
 * The sole protected-route presentation policy owner. It projects the settled
 * WP-02 lifecycle through metadata from the canonical route manifest; it never
 * restores, refreshes, mutates, or authorizes a session.
 */
export function RoutePolicyBoundary() {
  const matches = useMatches();
  const location = useLocation();
  const bootstrapPending = useAuthStore((state) => state.bootstrapPending);
  const restorePending = useAuthStore((state) => state.restorePending);
  const lifecycle = useAuthStore((state) => state.lifecycle);
  const restriction = useAuthStore((state) => state.restriction);
  const roles = useAuthStore((state) => state.roles);
  const routePolicy = matchedRoutePolicy(matches);
  // App root (`/`) is an authenticated-entry redirect for signed-in users,
  // but anonymous reviewers must reach the public Explore product — not a
  // login wall — so Google Filter 1 does not treat the app domain as gated.
  const isAppRoot = matches.some(
    (match) => match.id === ROUTE_IDS.AUTHENTICATED_ENTRY,
  );

  if (bootstrapPending || lifecycle === 'bootstrapping') {
    if (!restorePending) {
      return <RouteFallback />;
    }
    // A restore that waits for the server never sends the visitor to sign-in (#720). It waits in
    // place, so a session that comes back continues where it was asked for (the app root to the
    // map); at the app root the page also offers public Explore, so an outage is not a wall there.
    return <SessionRestorePendingPage exploreLink={isAppRoot} />;
  }

  if (lifecycle === 'account-restricted') {
    if (restriction === 'ACCOUNT_NOT_ACTIVE') {
      return <AccountSuspendedPage />;
    }
    if (restriction === 'ACCOUNT_NOT_VERIFIED') {
      return (
        <Navigate
          to={getRoutePath(
            AUTH_LIFECYCLE_DESTINATIONS.accountNotVerified,
          )}
          replace
        />
      );
    }
  }

  if (lifecycle === 'provisioning') {
    if (routePolicy.lifecycle === 'provisioning-only') {
      return <Outlet />;
    }
    return (
      <Navigate
        to={getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.provisioning)}
        replace
      />
    );
  }

  if (lifecycle === 'anonymous') {
    if (isAppRoot) {
      return (
        <Navigate
          to={getRoutePath(ROUTE_IDS.PUBLIC_EXPLORE)}
          replace
        />
      );
    }

    const returnPath = sanitizeInternalRedirect({
      pathname: location.pathname,
      search: location.search,
    });
    return (
      <Navigate
        to={{
          pathname: getRoutePath(AUTH_LIFECYCLE_DESTINATIONS.anonymous),
          search: createSanitizedLoginReturnSearch(returnPath),
        }}
        replace
      />
    );
  }

  if (routePolicy.lifecycle === 'provisioning-only') {
    return (
      <Navigate
        to={getRoutePath(
          AUTH_LIFECYCLE_DESTINATIONS.authenticatedDefault,
        )}
        replace
      />
    );
  }

  if (
    routePolicy.role === 'admin' &&
    !hasAdminRole(roles)
  ) {
    return <RoleDenied requirement="admin" />;
  }

  if (
    routePolicy.role === 'privileged' &&
    !hasPrivilegedRole(roles)
  ) {
    return <RoleDenied requirement="privileged" />;
  }

  return <Outlet />;
}
