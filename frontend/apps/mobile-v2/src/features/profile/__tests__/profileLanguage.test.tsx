import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { removeJson } from '@/services/jsonStore';
import { useAuthStore } from '@/state/authStore';
import { gatewayErrorBody, installFakeGateway, type GatewayReply } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));

/** The language chosen in Profile is the account's language too, so server-sent messages follow it. */
describe('profile language', () => {
  let uninstall: () => void = () => undefined;
  afterEach(async () => {
    uninstall();
    await removeJson('locale');
    await removeJson('locale-unsent');
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  it.each<[string, GatewayReply]>([
    ['saved', { status: 200, data: { preferredLocale: 'en' } }],
    ['refused', { status: 500, data: gatewayErrorBody('INTERNAL_ERROR') }],
  ])('saves the choice to the account and keeps it on the device when the call is %s', async (_name, reply) => {
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => ({ status: 200, data: { trustScore: 90, totalPoints: 10, currentLevel: 1 } }),
      'PATCH /users/me/preferences': () => reply,
    });
    uninstall = gateway.uninstall;
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-a', email: 'driver@parkio.test', roles: ['USER'] } as never,
    });
    renderWithProviders(
      <ToastProvider>
        <ProfileScreen />
      </ToastProvider>,
    );

    fireEvent.press(await screen.findByText('Dil'));
    fireEvent.press(await screen.findByText('English'));

    await waitFor(() =>
      expect(gateway.seen.find((r) => r.call === 'PATCH /users/me/preferences')?.body).toEqual({
        preferredLocale: 'en',
      }),
    );
    expect(await screen.findByText('Language')).toBeTruthy();
  });
});
