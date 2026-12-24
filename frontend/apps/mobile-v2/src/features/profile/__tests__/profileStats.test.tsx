import { act, fireEvent, screen } from '@testing-library/react-native';
import { ToastProvider } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { gatewayErrorBody, installFakeGateway, type GatewayReply } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';

// The tab stays mounted: a visit is a focus, not a mount.
const mockFocusEffects = new Set<() => void>();
jest.mock('expo-router', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
    useFocusEffect: (effect: () => undefined | (() => void)) =>
      useEffect(() => {
        mockFocusEffects.add(effect);
        effect();
        return () => {
          mockFocusEffects.delete(effect);
        };
      }, [effect]),
  };
});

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

  // MB-22: a share, a check or a decision changes them while the tab stays mounted.
  it('reads the values again on a visit after more than a minute, not before', async () => {
    let trustScore = 40;
    const { seen, uninstall: restore } = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => ({ status: 200, data: { trustScore, totalPoints: 10, currentLevel: 1 } }),
    });
    uninstall = restore;
    const reads = () => seen.filter(({ call }) => call === 'GET /users/me/stats').length;
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-a', email: 'driver@parkio.test', roles: ['USER'] } as never,
    });
    renderWithProviders(
      <ToastProvider>
        <ProfileScreen />
      </ToastProvider>,
    );
    await screen.findByLabelText('Güven puanı, 100 üzerinden 40');
    const before = reads();
    const visit = () => act(async () => mockFocusEffects.forEach((effect) => effect()));

    trustScore = 55;
    const start = Date.now();
    const clock = jest.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(start + 40_000);
      await visit();
      expect(reads()).toBe(before);

      clock.mockReturnValue(start + 70_000);
      await visit();
      expect(reads()).toBe(before + 1);
    } finally {
      clock.mockRestore();
    }
    expect(await screen.findByLabelText('Güven puanı, 100 üzerinden 55')).toBeTruthy();
  });
});
