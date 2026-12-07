import { NotFoundError, UnauthorizedError, isParkioApiError } from '@parkio/api-client';

/**
 * Whether a failed Explore read means the server does not offer anonymous Explore (#679).
 * With `PARKIO_PUBLIC_EXPLORE_ENABLED` off the gateway does not list the route as public, so
 * the anonymous request is answered 401 (`MISSING_TOKEN`); with only parking-service's flag
 * off its controller is absent, so 404. A retry cannot succeed in either case.
 */
export function isPublicExploreOffError(error: unknown): boolean {
  if (error instanceof UnauthorizedError || error instanceof NotFoundError) return true;
  return isParkioApiError(error) && (error.status === 401 || error.status === 404);
}
