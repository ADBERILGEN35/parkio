import type { ComponentType } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
} from '@/services/secureStore';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import { installFakeGateway, type GatewayReply } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';
import SuspendedScreen from '../../../../app/(main)/suspended';

const mockReplace = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));

/**
 * MB-27: the welcome page was there at once, and up to eight seconds later, with the server's answer,
 * the page behind it went to the welcome page again: out of the sign-in form opened meanwhile.
 */
describe('sign-out while the server is slow', () => {
  let uninstall: () => void = () => undefined;
  let answerLogout: (reply: GatewayReply) => void;

  beforeEach(async () => {
    jest.clearAllMocks();
    const kept = new Map<string, string>();
    __setSecureStoreBackendForTests({
      getItemAsync: async (key) => kept.get(key) ?? null,
      setItemAsync: async (key, value) => void kept.set(key, value),
      deleteItemAsync: async (key) => void kept.delete(key),
    });
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await tokenStorage.persistSession({
      accessToken: 'access-live',
      refreshToken: 'refresh-live',
      userId: 'user-a',
    });
    useAuthStore.getState().setSession({ id: 'user-a', email: 'a@parkio.test', roles: ['USER'] } as never);
    const logout = new Promise<GatewayReply>((resolve) => {
      answerLogout = resolve;
    });
    const installed = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => ({
        status: 200,
        data: { trustScore: 90, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 },
      }),
      'POST /auth/logout': () => logout,
    });
    uninstall = installed.uninstall;
  });

  afterEach(() => {
    uninstall();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it.each<[string, ComponentType, string]>([
    ['the profile', ProfileScreen, tr['profile.signOut']],
    ['the suspended page', SuspendedScreen, tr['auth.suspended.signOut']],
  ])('leaves %s at once, and only once', async (_name, Screen, label) => {
    renderWithProviders(
      <ToastProvider>
        <Screen />
      </ToastProvider>,
    );
    fireEvent.press(await screen.findByRole('button', { name: label }));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(onboarding)/welcome'), {
      timeout: 1_500,
    });
    expect(useAuthStore.getState().status).toBe('anonymous');
    mockReplace.mockClear();

    await act(async () => {
      answerLogout({ status: 204 });
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
