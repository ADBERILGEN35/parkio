import { RouteFallback } from '@/components/RouteFallback';
import { useLinkLocale } from '@/i18n/useLinkLocale';

/**
 * What the sign-in and registration pages show while a direct load restores the session (D-D6):
 * neither the form, which a signed-in visitor must not see flash, nor the app. A link's language
 * is shown meanwhile, as the page itself would show it, and stored only once the restore settles
 * signed out (CL-F21).
 */
export function AuthPageRestoring() {
  useLinkLocale();
  return <RouteFallback />;
}
