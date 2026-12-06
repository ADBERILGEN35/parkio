import { useCallback, useEffect, useState } from 'react';
import { useAuthStore } from '@/auth/store';
import { AuthGateDialog, type AuthGateIntent } from './AuthGateDialog';

/**
 * Shared anonymous write/detail gate. Returns true when the caller may proceed.
 */
export function useRequireAuth() {
  const isAuthenticated = useAuthStore((state) => state.isAuthenticated);
  const [open, setOpen] = useState(false);
  const [returnPath, setReturnPath] = useState<string | null>(null);
  const [intent, setIntent] = useState<AuthGateIntent>('generic');

  const requireAuth = useCallback(
    (resumePath?: string | null, gateIntent: AuthGateIntent = 'generic') => {
      if (isAuthenticated) return true;
      setReturnPath(resumePath ?? null);
      setIntent(gateIntent);
      setOpen(true);
      return false;
    },
    [isAuthenticated],
  );

  const closeGate = useCallback(() => {
    setOpen(false);
    setReturnPath(null);
    setIntent('generic');
  }, []);

  // A gate opened while a public page's load restores the session (#811) closes when the session
  // comes back: it would otherwise keep offering sign-in to a visitor who is signed in.
  useEffect(() => {
    if (isAuthenticated) {
      closeGate();
    }
  }, [isAuthenticated, closeGate]);

  const authGate = (
    <AuthGateDialog
      open={open}
      onClose={closeGate}
      returnPath={returnPath}
      intent={intent}
    />
  );

  return { requireAuth, authGate, isAuthenticated };
}
