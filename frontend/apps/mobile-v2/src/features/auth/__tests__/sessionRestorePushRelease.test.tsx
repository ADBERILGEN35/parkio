import { act, fireEvent, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import SessionRestoreScreen from '../../../../app/session-restore';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockSignOut = jest.fn();
const mockUnregisterForNotificationsAsync = jest.fn();
const mockSetAutoServerRegistrationEnabledAsync = jest.fn();

jest.mock('expo-router', () => {
  const { Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return { Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text> };
});

jest.mock('@/services/auth', () => ({
  retrySessionRestore: async () => undefined,
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

jest.mock('expo-notifications', () => ({
  unregisterForNotificationsAsync: (...args: unknown[]) => mockUnregisterForNotificationsAsync(...args),
  setAutoServerRegistrationEnabledAsync: (...args: unknown[]) => mockSetAutoServerRegistrationEnabledAsync(...args),
}));

/**
 * MAUTH-12: a cold start whose restore is pending has no session, so its sign-out cannot
 * deactivate this device's push token on the server, and the signed-out account's pushes would
 * keep arriving. The device gives the token up at the push service instead.
 */
describe('sign-out while the session waits to be restored', () => {
  beforeEach(() => {
    mockSignOut.mockReset();
    mockSignOut.mockImplementation(async () => {
      useAuthStore.getState().clearSession();
      return { allDevicesRevoked: false };
    });
    mockUnregisterForNotificationsAsync.mockReset();
    mockUnregisterForNotificationsAsync.mockResolvedValue(undefined);
    mockSetAutoServerRegistrationEnabledAsync.mockReset();
    mockSetAutoServerRegistrationEnabledAsync.mockResolvedValue(undefined);
    useAuthStore.setState({ status: 'restorePending', user: null });
  });

  it("gives this device's push token up and signs out", async () => {
    renderWithProviders(<SessionRestoreScreen />);

    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['auth.restorePending.signOut'] }));
    });

    expect(mockSetAutoServerRegistrationEnabledAsync).toHaveBeenCalledWith(false);
    expect(mockUnregisterForNotificationsAsync).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('redirect')).toHaveTextContent('/');
  });

  it('gives no token up when the user retries instead', async () => {
    renderWithProviders(<SessionRestoreScreen />);

    await act(async () => {
      fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));
    });

    expect(mockUnregisterForNotificationsAsync).not.toHaveBeenCalled();
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});
