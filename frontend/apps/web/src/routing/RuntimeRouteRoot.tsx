import { useContext, useEffect } from 'react';
import { useRouteError } from 'react-router-dom';
import { AppRuntimeContext } from '@/app/AppRuntimeContext';
import { RouteAccessibility } from '@/components/RouteAccessibility';
import { setRouteDataContext } from './route-data-prefetch';

export function RuntimeRouteRoot() {
  const runtime = useContext(AppRuntimeContext);
  // The page data started on a link's intent uses this app's client and session (E2E-WE-04).
  useEffect(() => {
    if (!runtime) return undefined;
    return setRouteDataContext({
      queryClient: runtime.queryClient,
      sdk: runtime.sdk,
      signedIn: () => runtime.authStore.getState().lifecycle === 'authenticated',
    });
  }, [runtime]);
  return <RouteAccessibility />;
}

/**
 * The root route's error element. React Router catches whatever a route throws while it renders,
 * a lazy page whose chunk failed to load included, in a boundary of its own around the root route,
 * and without an error element it shows its developer screen. Throwing the error again hands it to
 * the application's error boundary around the router.
 */
export function RouteErrorEscalation(): never {
  throw useRouteError();
}
