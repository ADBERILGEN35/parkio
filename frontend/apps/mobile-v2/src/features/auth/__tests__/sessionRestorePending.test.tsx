/* eslint-disable @typescript-eslint/no-require-imports */
import { act, fireEvent, renderHook, screen } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { en, tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { RESTORE_RETRY_COOLDOWN_MS, useSessionRestoreRetry } from '../useSessionRestoreRetry';
import SessionRestoreScreen from '../../../../app/session-restore';
import Index from '../../../../app/index';
import AuthLayout from '../../../../app/(auth)/_layout';
import MainLayout from '../../../../app/(main)/_layout';
import OnboardingLayout from '../../../../app/(onboarding)/_layout';
import PublicLayout from '../../../../app/(public)/_layout';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockRetrySessionRestore = jest.fn();
const mockSignOut = jest.fn();

jest.mock('expo-router', () => {
  const { Text } = require('react-native');
  function Stack() {
    return <Text testID="stack">stack</Text>;
  }
  Stack.Screen = function StackScreen() {
    return null;
  };
  return {
    Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text>,
    Stack,
    // The (main) layout reads the pathname for its suspended redirect (#693).
    usePathname: () => '/',
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn() }),
  };
});

jest.mock('@/services/auth', () => ({
  retrySessionRestore: (...args: unknown[]) => mockRetrySessionRestore(...args),
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

/**
 * #672 (AUTH-19): a cold start whose restore failed transiently keeps the stored session and shows
 * a pending state instead of the anonymous app, where a second sign-in would make a second
 * session. It re-bootstraps on reconnect, on return to the foreground, and on request.
 */
describe('session restore pending', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRetrySessionRestore.mockResolvedValue(undefined);
    mockSignOut.mockImplementation(async () => {
      useAuthStore.getState().clearSession();
      return { allDevicesRevoked: false };
    });
    useAuthStore.setState({ status: 'restorePending', user: null, sessionEpoch: 0 });
    useOnboardingStore.setState({ completed: true });
  });

  it('has its copy in Turkish (siz) and English', () => {
    expect(tr['auth.restorePending.title']).toBe('Oturumunuz açılmayı bekliyor');
    expect(tr['auth.restorePending.body']).toBe(
      'Oturumunuzu açmak için sunucuya ulaşmamız gerekiyor. Bağlantı geri geldiğinde veya uygulamaya döndüğünüzde yeniden deneyeceğiz.',
    );
    expect(en['auth.restorePending.title']).toBe('Your session is waiting to open');
    expect(en['auth.restorePending.body']).toBe(
      'We need to reach the server to open your session. We will try again when the connection is back or when you return to the app.',
    );
  });

  it('shows the pending state, and retries on request', async () => {
    renderWithProviders(<SessionRestoreScreen />);

    expect(screen.getByText(tr['auth.restorePending.title'])).toBeOnTheScreen();
    expect(screen.getByText(tr['auth.restorePending.body'])).toBeOnTheScreen();
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));
    });

    expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);
  });

  // From the review of #697: a lasting non-401 refresh answer must not trap the user here.
  it('offers a way out: signing out leaves the pending state', async () => {
    renderWithProviders(<SessionRestoreScreen />);

    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.restorePending.signOut'] }));
    });

    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockRetrySessionRestore).not.toHaveBeenCalled();
    expect(screen.getByTestId('redirect')).toHaveTextContent('/');
  });

  it('has its sign-out label in Turkish (siz) and English', () => {
    expect(tr['auth.restorePending.signOut']).toBe('Çıkış yapın');
    expect(en['auth.restorePending.signOut']).toBe('Sign out');
  });

  it('leaves the pending state once the session is restored or gone', () => {
    useAuthStore.setState({ status: 'authenticated' });
    renderWithProviders(<SessionRestoreScreen />);

    expect(screen.getByTestId('redirect')).toHaveTextContent('/');
  });

  it.each([
    ['the entry route', Index],
    ['the sign-in screens', AuthLayout],
    ['the signed-in app', MainLayout],
    ['onboarding', OnboardingLayout],
    ['public Explore', PublicLayout],
  ])('sends %s to the pending state', (_label, Screen) => {
    renderWithProviders(<Screen />);

    expect(screen.getByTestId('redirect')).toHaveTextContent('/session-restore');
  });

  describe('re-bootstrap triggers', () => {
    beforeEach(() => {
      jest.useFakeTimers();
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    function lastNetInfoListener() {
      const calls = (NetInfo.addEventListener as jest.Mock).mock.calls;
      return calls[calls.length - 1][0] as (state: { isConnected: boolean | null }) => void;
    }

    function captureAppState() {
      const listeners: ((state: AppStateStatus) => void)[] = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
        listeners.push(listener as (state: AppStateStatus) => void);
        return { remove: jest.fn() } as never;
      });
      return (state: AppStateStatus) => act(() => listeners.forEach((listener) => listener(state)));
    }

    // From the review of #697: NetInfo calls a new listener at once with its current state. That
    // is not a reconnect, and after an online failure (a 5xx or a 429) it must not send another
    // refresh straight away.
    it('does not retry on the state NetInfo reports when it subscribes', () => {
      renderHook(() => useSessionRestoreRetry());

      act(() => lastNetInfoListener()({ isConnected: true }));
      act(() => jest.advanceTimersByTime(RESTORE_RETRY_COOLDOWN_MS * 2));

      expect(mockRetrySessionRestore).not.toHaveBeenCalled();
    });

    it('retries when the connection comes back, after the cool-down', () => {
      renderHook(() => useSessionRestoreRetry());

      act(() => lastNetInfoListener()({ isConnected: false }));
      act(() => lastNetInfoListener()({ isConnected: true }));
      // The failed attempt was just now: the retry waits for the cool-down instead of firing.
      expect(mockRetrySessionRestore).not.toHaveBeenCalled();
      act(() => jest.advanceTimersByTime(RESTORE_RETRY_COOLDOWN_MS));

      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);
    });

    it('retries at once when the connection comes back after the cool-down', () => {
      renderHook(() => useSessionRestoreRetry());
      act(() => jest.advanceTimersByTime(RESTORE_RETRY_COOLDOWN_MS));

      act(() => lastNetInfoListener()({ isConnected: false }));
      act(() => lastNetInfoListener()({ isConnected: true }));

      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);
    });

    it('retries when the app returns to the foreground, at most once per cool-down', () => {
      const appState = captureAppState();
      renderHook(() => useSessionRestoreRetry());
      act(() => jest.advanceTimersByTime(RESTORE_RETRY_COOLDOWN_MS));

      appState('background');
      expect(mockRetrySessionRestore).not.toHaveBeenCalled();
      appState('active');
      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);

      appState('background');
      appState('active');
      appState('active');
      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);
      act(() => jest.advanceTimersByTime(RESTORE_RETRY_COOLDOWN_MS));
      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(2);
    });

    it('drops a waiting retry once the restore is no longer pending', () => {
      const { rerender } = renderHook(() => useSessionRestoreRetry());
      act(() => lastNetInfoListener()({ isConnected: false }));
      act(() => lastNetInfoListener()({ isConnected: true }));

      act(() => useAuthStore.setState({ status: 'authenticated' }));
      rerender({});
      act(() => jest.advanceTimersByTime(RESTORE_RETRY_COOLDOWN_MS));

      expect(mockRetrySessionRestore).not.toHaveBeenCalled();
    });

    it('listens only while a restore is pending', () => {
      useAuthStore.setState({ status: 'authenticated' });
      (NetInfo.addEventListener as jest.Mock).mockClear();

      renderHook(() => useSessionRestoreRetry());

      expect(NetInfo.addEventListener).not.toHaveBeenCalled();
    });
  });
});
