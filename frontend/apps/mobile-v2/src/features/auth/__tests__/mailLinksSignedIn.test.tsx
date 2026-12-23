import { act, fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import AuthLayout from '../../../../app/(auth)/_layout';
import ResetPasswordScreen from '../../../../app/(auth)/reset-password';

let mockPathname = '/login';
const mockSteps: string[] = [];
const mockSignOut = jest.fn();
const mockUnregister = jest.fn();
const mockReset = jest.fn();

jest.mock('expo-router', () => {
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Redirect: ({ href }: { href: string }) => <ReactNative.Text testID="redirect">{href}</ReactNative.Text>,
    Stack: () => <ReactNative.Text testID="stack">stack</ReactNative.Text>,
    usePathname: () => mockPathname,
    useLocalSearchParams: () => ({ token: 'synthetic-reset-token' }),
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  };
});
jest.mock('@/services/api', () => ({
  authApi: { resetPassword: (...args: unknown[]) => mockReset(...args) },
}));
jest.mock('@/services/auth', () => ({ signOut: () => mockSignOut() }));
jest.mock('@/services/pushNotifications', () => ({ unregisterPushToken: () => mockUnregister() }));

const NEW = 'Synthetic-pass-42';

/** MC-05 / D-D6: a mail link works on a phone where somebody is signed in, as in a browser. */
describe('mail links while somebody is signed in', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockSteps.length = 0;
    mockReset.mockImplementation(async () => void mockSteps.push('reset'));
    mockUnregister.mockImplementation(async () => void mockSteps.push('push'));
    mockSignOut.mockImplementation(async () => {
      mockSteps.push('sign out');
      useAuthStore.setState({ status: 'anonymous', user: null });
    });
  });

  it.each(['authenticated', 'suspended', 'restorePending'] as const)('opens the link pages while %s', (status) => {
    useAuthStore.setState({ status });
    for (const path of ['/reset-password', '/verify-email']) {
      mockPathname = path;
      const view = renderWithProviders(<AuthLayout />);
      expect(screen.queryByTestId('redirect')).toBeNull();
      expect(screen.getByTestId('stack')).toBeOnTheScreen();
      view.unmount();
    }
    mockPathname = '/login';
    renderWithProviders(<AuthLayout />);
    expect(screen.getByTestId('redirect')).toBeOnTheScreen();
  });

  async function resetPassword() {
    renderWithProviders(<ResetPasswordScreen />);
    fireEvent.changeText(screen.getByLabelText(tr['auth.reset.newPassword']), NEW);
    fireEvent.changeText(screen.getByLabelText(tr['auth.reset.confirmPassword']), NEW);
    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.reset.cta'] }));
    });
  }

  // The reset ended every session of the account on the server, as the web does it.
  it.each(['authenticated', 'suspended', 'restorePending'] as const)(
    'leaves the old session of this phone after a reset while %s',
    async (status) => {
      useAuthStore.setState({ status });
      await resetPassword();
      expect(mockSteps).toEqual(['reset', 'push', 'sign out']);
      expect(screen.getByText(tr['auth.reset.successTitle'])).toBeOnTheScreen();
    },
  );

  it('leaves a session alone that was started while the answer was on its way', async () => {
    useAuthStore.setState({ status: 'authenticated' });
    let answer: () => void = () => undefined;
    mockReset.mockImplementationOnce(() => new Promise<void>((resolve) => (answer = resolve)));
    await resetPassword();
    act(() => useAuthStore.setState((state) => ({ sessionGeneration: state.sessionGeneration + 1 })));
    await act(async () => answer());
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockUnregister).not.toHaveBeenCalled();
  });

  it('shows the success also when the clean-up fails', async () => {
    useAuthStore.setState({ status: 'authenticated' });
    mockUnregister.mockRejectedValue(new Error('offline'));
    mockSignOut.mockRejectedValue(new Error('storage'));
    await resetPassword();
    expect(screen.getByText(tr['auth.reset.successTitle'])).toBeOnTheScreen();
  });

  it('keeps the session when the reset was refused, and has none to leave when signed out', async () => {
    useAuthStore.setState({ status: 'authenticated' });
    mockReset.mockRejectedValueOnce(new Error('refused'));
    await resetPassword();
    expect(mockSignOut).not.toHaveBeenCalled();

    screen.unmount();
    useAuthStore.setState({ status: 'anonymous' });
    await resetPassword();
    expect(mockReset).toHaveBeenCalledTimes(2);
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});
