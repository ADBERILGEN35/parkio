import { screen } from '@testing-library/react-native';
import { en } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { gatewayErrorBody, installFakeGateway, type GatewayReply } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));

const NOTE =
  'Güven puanı 100 ile başlar. Moderatör kararları düşürebilir; doğrulanan ya da başka sürücülerin aldığı paylaşımlarınız yeniden yükseltir. Şu anda hiçbir özelliği etkilemez.';

/** PG-17: "your trust score went down from 100 to 90" stood nowhere explained. */
describe('what the trust score is, in the profile', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => {
    uninstall();
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  function openProfile(stats: GatewayReply) {
    uninstall = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => stats,
    }).uninstall;
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-a', email: 'driver@parkio.test', roles: ['USER'] } as never,
    });
    renderWithProviders(<ProfileScreen />);
  }

  it('says where it starts, what moves it and that nothing depends on it', async () => {
    openProfile({ status: 200, data: { trustScore: 90, totalPoints: 10, currentLevel: 1 } });
    expect(await screen.findByLabelText('Güven puanı, 100 üzerinden 90')).toBeOnTheScreen();
    expect(screen.getByText(NOTE)).toBeOnTheScreen();
    expect(en['profile.stats.trustNote']).toBe(
      'Your trust score starts at 100. A moderator’s decision can lower it; spots of yours that are verified or claimed raise it again. No feature depends on it today.',
    );
  });

  it('explains no score that could not be loaded', async () => {
    openProfile({ status: 403, data: gatewayErrorBody('FORBIDDEN') });
    expect(await screen.findByText('Puanlarınız yüklenemedi.')).toBeOnTheScreen();
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});
