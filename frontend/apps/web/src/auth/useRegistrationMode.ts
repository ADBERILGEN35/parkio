import { REGISTRATION_MODES, type RegistrationMode } from '@parkio/types';
import { useEffect, useState } from 'react';
import { useParkioSdk } from '@/app/AppRuntimeContext';
import { frontendConfig } from '@/config/env';

export interface RegistrationModeState {
  readonly mode: RegistrationMode;
  /** Whether the server gave `mode`. Before its answer, and after a failed check, `mode` is a guess. */
  readonly confirmed: boolean;
}

/** Runtime mode is authoritative; failures retain the fail-safe CLOSED state. */
export function useRegistrationModeState(): RegistrationModeState {
  const { authApi } = useParkioSdk();
  const [mode, setMode] = useState<RegistrationMode>(frontendConfig.registrationModeBootstrap);
  const [confirmed, setConfirmed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    authApi.getRegistrationMode(controller.signal)
      .then((response) => {
        const known = REGISTRATION_MODES.includes(response.mode);
        setMode(known ? response.mode : 'CLOSED');
        setConfirmed(known);
      })
      .catch(() => setMode('CLOSED'));
    return () => controller.abort();
  }, [authApi]);

  return { mode, confirmed };
}

export function useRegistrationMode(): RegistrationMode {
  return useRegistrationModeState().mode;
}
