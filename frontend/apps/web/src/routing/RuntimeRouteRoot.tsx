import { useRouteError } from 'react-router-dom';
import { RouteAccessibility } from '@/components/RouteAccessibility';

export function RuntimeRouteRoot() {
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
