import { useEffect } from 'react';
import { AppState } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { retrySessionRestore } from '@/services/auth';
import { useAuthStore } from '@/state/authStore';

/**
 * No automatic retry within this long of the previous attempt; a trigger inside it waits for the
 * end of it instead of being dropped.
 */
export const RESTORE_RETRY_COOLDOWN_MS = 5_000;

/**
 * While a cold-start restore is pending (#672), retries it when the connection comes back and when
 * the app returns to the foreground. Mounted once, by the root layout.
 *
 * NetInfo calls a new listener at once with its current state: that is not a reconnect, so only a
 * change from offline to online triggers. And since the failed attempt was just now, every
 * automatic retry keeps a cool-down from the previous one, which also spaces retries after a 429.
 */
export function useSessionRestoreRetry(): void {
  const pending = useAuthStore((s) => s.status === 'restorePending');

  useEffect(() => {
    if (!pending) {
      return undefined;
    }
    // The failed attempt that made the restore pending happened just now.
    let lastAttemptAt = Date.now();
    let waiting: ReturnType<typeof setTimeout> | null = null;
    let wasConnected: boolean | null = null;

    const attempt = () => {
      waiting = null;
      lastAttemptAt = Date.now();
      void retrySessionRestore();
    };
    const trigger = () => {
      if (waiting) {
        return;
      }
      const wait = lastAttemptAt + RESTORE_RETRY_COOLDOWN_MS - Date.now();
      if (wait > 0) {
        waiting = setTimeout(attempt, wait);
      } else {
        attempt();
      }
    };

    const unsubscribeNetInfo = NetInfo.addEventListener((state) => {
      if (state.isConnected === null) {
        return;
      }
      if (state.isConnected && wasConnected === false) {
        trigger();
      }
      wasConnected = state.isConnected;
    });
    const appState = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        trigger();
      }
    });
    return () => {
      unsubscribeNetInfo();
      appState.remove();
      if (waiting) {
        clearTimeout(waiting);
      }
    };
  }, [pending]);
}
