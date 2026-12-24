import { REGISTRATION_MODES, type RegistrationMode } from '@parkio/types';
import { useCallback, useEffect, useState } from 'react';
import { useParkioSdk } from '@/app/AppRuntimeContext';

/**
 * The server's registration mode, or where the check stands: `CHECKING` while it runs, `UNAVAILABLE`
 * when it failed. Neither says registration is closed; only the server's answer does.
 */
export type RegistrationModeStatus = RegistrationMode | 'CHECKING' | 'UNAVAILABLE';

/** Where a visitor who wants an account goes while the mode is `CLOSED`. */
export const WAITLIST_URL = 'https://parkio.dev/#waitlist';

export interface RegistrationModeState {
  readonly mode: RegistrationModeStatus;
  /** Whether the server gave `mode`. An answer this build does not know shows as `CLOSED`, unconfirmed. */
  readonly confirmed: boolean;
  /** Asks the server again, for example after `UNAVAILABLE`. */
  readonly retry: () => void;
}

export function useRegistrationModeState(): RegistrationModeState {
  const { authApi } = useParkioSdk();
  const [mode, setMode] = useState<RegistrationModeStatus>('CHECKING');
  const [confirmed, setConfirmed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setMode('CHECKING');
    setConfirmed(false);
    authApi.getRegistrationMode(controller.signal)
      .then((response) => {
        if (controller.signal.aborted) return;
        const known = REGISTRATION_MODES.includes(response.mode);
        // A mode this build does not know keeps the fail-safe: no form the server would refuse.
        setMode(known ? response.mode : 'CLOSED');
        setConfirmed(known);
      })
      .catch(() => {
        // A request this effect cancelled (unmount, StrictMode) is not a failed check.
        if (!controller.signal.aborted) setMode('UNAVAILABLE');
      });
    return () => controller.abort();
  }, [authApi, attempt]);

  const retry = useCallback(() => setAttempt((value) => value + 1), []);
  return { mode, confirmed, retry };
}

export function useRegistrationMode(): RegistrationModeStatus {
  return useRegistrationModeState().mode;
}
