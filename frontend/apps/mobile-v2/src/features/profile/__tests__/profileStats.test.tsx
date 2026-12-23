import { fireEvent, screen } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { gatewayErrorBody, installFakeGateway, type GatewayReply } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));

/** N4: a trust score that has not arrived is not "100, high trust". */
describe('trust score in the profile', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => {
    uninstall();
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  it('says that the values could not be loaded, and shows them after another try', async () => {
    let reply: GatewayReply = { status: 403, data: gatewayErrorBody('FORBIDDEN') };
    uninstall = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => reply,
    }).uninstall;
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-a', email: 'driver@parkio.test', roles: ['USER'] } as never,
    });
    renderWithProviders(
      <ToastProvider>
        <ProfileScreen />
      </ToastProvider>,
    );

    expect(screen.queryByLabelText('Güven puanı, 100 üzerinden 100')).toBeNull();
    expect(await screen.findByText('Puanlarınız yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText('Yüksek güven')).toBeNull();

    reply = { status: 200, data: { trustScore: 40, totalPoints: 10, currentLevel: 1 } };
    fireEvent.press(screen.getByLabelText('Tekrar dene'));
    expect(await screen.findByLabelText('Güven puanı, 100 üzerinden 40')).toBeTruthy();
    expect(screen.queryByText('Puanlarınız yüklenemedi.')).toBeNull();
  });
});
