import { useEffect } from 'react';
import { useAppRuntime } from '@/app/AppRuntimeContext';
import {
  findRouteManifestEntryByPath,
  type RouteBootstrapPolicy,
} from '@/routing/route-manifest';
import type { AuthBootstrapEntry } from './session';

function bootstrapEntry(policy: RouteBootstrapPolicy | undefined): AuthBootstrapEntry {
  switch (policy) {
    case 'protected-await':
      return 'protected';
    case 'public-restore':
      return 'public-restore';
    default:
      return 'public';
  }
}

/**
 * Starts the runtime-scoped bootstrap policy selected by canonical route metadata.
 * Public entry settles immediately; protected entry, and the public pages that show who is
 * signed in (#811), restore through the SDK-owned refresh coordinator.
 */
export function AuthBootstrap() {
  const { authSession, router } = useAppRuntime();
  const route = findRouteManifestEntryByPath(
    router.state.location.pathname,
  );
  const entry = bootstrapEntry(route?.bootstrap);

  useEffect(() => {
    void authSession.bootstrap(entry);
  }, [authSession, entry]);

  return null;
}
