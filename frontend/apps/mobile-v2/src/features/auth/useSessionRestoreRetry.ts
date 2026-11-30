import { useEffect } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { retrySessionRestore } from '@/services/auth';
import { useAuthStore } from '@/state/authStore';

/**
 * While a cold-start restore is pending (#672), retries it when the connection comes back and when
 * the app returns to the foreground. Mounted once, by the root layout.
 */
export function useSessionRestoreRetry(): void {
  const pending = useAuthStore((s) => s.status === 'restorePending');

  useEffect(() => {
    if (!pending) {
      return undefined;
    }
    const unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      if (state.isConnected) {
        void retrySessionRestore();
      }
    });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        void retrySessionRestore();
      }
    });
    return () => {
      unsubscribeNetInfo();
      appState.remove();
    };
  }, [pending]);
}
