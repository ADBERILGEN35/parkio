import { queryOptions, useQuery } from '@tanstack/react-query';
import { REGISTRATION_MODES, type RegistrationMode } from '@parkio/types';
import { registrationKeys } from '@/data/keys';
import { authApi } from '@/services/api';

const registrationModeQueryOptions = queryOptions({
  queryKey: registrationKeys.mode(),
  queryFn: async ({ signal }): Promise<RegistrationMode> => {
    const { mode } = await authApi.getRegistrationMode(signal);
    // A mode this version does not know offers no sign-up.
    return REGISTRATION_MODES.includes(mode) ? mode : 'CLOSED';
  },
});

/**
 * Authoritative registration mode from GET /auth/registration-mode, as a query: `data` is undefined
 * until the server has answered. "Not known" never reads as "closed" (MB-12), and never as open.
 */
export function useRegistrationModeQuery() {
  return useQuery(registrationModeQueryOptions);
}

/** The mode alone; null while the server has not said it. */
export function useRegistrationMode(): RegistrationMode | null {
  return useRegistrationModeQuery().data ?? null;
}

/**
 * Signup CTAs / register form are allowed only while registration is OPEN. INVITE sign-up needs the
 * invitation link's token, which opens the web sign-up and never reaches this app, so the form could
 * only fail with REGISTRATION_INVITE_REQUIRED; the register screen explains the invitation instead.
 */
export function isRegistrationSignupAllowed(mode: RegistrationMode | null): boolean {
  return mode === 'OPEN';
}
