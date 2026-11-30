/* eslint-disable @typescript-eslint/no-require-imports */
import { act, fireEvent, renderHook, screen } from '@testing-library/react-native';
import { AppState, type AppStateStatus } from 'react-native';
import NetInfo from '@react-native-community/netinfo';
import { en, tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { useSessionRestoreRetry } from '../useSessionRestoreRetry';
import SessionRestoreScreen from '../../../../app/session-restore';
import Index from '../../../../app/index';
import AuthLayout from '../../../../app/(auth)/_layout';
import MainLayout from '../../../../app/(main)/_layout';
import OnboardingLayout from '../../../../app/(onboarding)/_layout';
import PublicLayout from '../../../../app/(public)/_layout';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockRetrySessionRestore = jest.fn();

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
    function lastNetInfoListener() {
      const calls = (NetInfo.addEventListener as jest.Mock).mock.calls;
      return calls[calls.length - 1][0] as (state: { isConnected: boolean | null }) => void;
    }

    it('retries when the connection comes back', () => {
      renderHook(() => useSessionRestoreRetry());

      act(() => lastNetInfoListener()({ isConnected: false }));
      expect(mockRetrySessionRestore).not.toHaveBeenCalled();
      act(() => lastNetInfoListener()({ isConnected: true }));

      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);
    });

    it('retries when the app returns to the foreground', () => {
      const appStateListeners: ((state: AppStateStatus) => void)[] = [];
      jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
        appStateListeners.push(listener as (state: AppStateStatus) => void);
        return { remove: jest.fn() } as never;
      });
      renderHook(() => useSessionRestoreRetry());

      act(() => appStateListeners.forEach((listener) => listener('background')));
      expect(mockRetrySessionRestore).not.toHaveBeenCalled();
      act(() => appStateListeners.forEach((listener) => listener('active')));

      expect(mockRetrySessionRestore).toHaveBeenCalledTimes(1);
    });

    it('listens only while a restore is pending', () => {
      useAuthStore.setState({ status: 'authenticated' });
      (NetInfo.addEventListener as jest.Mock).mockClear();

      renderHook(() => useSessionRestoreRetry());

      expect(NetInfo.addEventListener).not.toHaveBeenCalled();
    });
  });
});
