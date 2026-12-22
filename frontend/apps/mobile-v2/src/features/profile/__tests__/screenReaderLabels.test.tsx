import { screen } from '@testing-library/react-native';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { LevelProgressBar } from '@/components/ui/LevelProgressBar';
import { ListRow } from '@/components/ui/ListRow';
import { TrustRing } from '@/components/ui/TrustRing';
import { en } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: jest.fn(async () => undefined),
}));

/** MPROF-10: what TalkBack and VoiceOver say on the profile hub and in the shared controls. */
describe('screen-reader labels', () => {
  let uninstall: () => void = () => undefined;
  afterEach(() => uninstall());

  it('names the trust score, the level and the points, and says the chosen language', async () => {
    const gateway = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => ({ status: 200, data: { trustScore: 90, totalPoints: 10, currentLevel: 1 } }),
    });
    uninstall = gateway.uninstall;
    renderWithProviders(
      <ToastProvider>
        <ProfileScreen />
      </ToastProvider>,
    );

    expect(await screen.findByLabelText('Güven puanı, 100 üzerinden 90')).toBeTruthy();
    expect(screen.getByLabelText('Seviye 1')).toBeTruthy();
    expect(screen.getByLabelText('10 puan')).toBeTruthy();
    expect(screen.getByLabelText('Dil, Türkçe')).toBeTruthy();
  });

  it('reads a row with its current value, unless the row says something else', () => {
    renderWithProviders(
      <>
        <ListRow label="Dil" sublabel="Türkçe" onPress={jest.fn()} />
        <ListRow label="Bildirimler" sublabel="Yeni" accessibilityLabel="Bildirimler, 2 okunmamış" onPress={jest.fn()} />
      </>,
    );

    expect(screen.getByLabelText('Dil, Türkçe')).toBeTruthy();
    expect(screen.getByLabelText('Bildirimler, 2 okunmamış')).toBeTruthy();
  });

  it('names the trust ring and the level progress bar', () => {
    renderWithProviders(
      <>
        <TrustRing score={72.4} />
        <LevelProgressBar fraction={0.4} />
      </>,
    );

    expect(screen.getByLabelText('Güven puanı, 100 üzerinden 72')).toBeTruthy();
    const bar = screen.getByLabelText('Seviye ilerlemesi');
    expect(bar.props.accessibilityValue).toEqual({ min: 0, max: 100, now: 40 });
    expect(en['trust.ring']).toBe('Trust score {score} of 100');
  });

  it('keeps the dialog scrim out of TalkBack, which does not honour accessibilityViewIsModal', () => {
    renderWithProviders(
      <ConfirmModal
        visible
        title="Tüm oturumlar kapatılsın mı?"
        confirmLabel="Kapat"
        cancelLabel="Vazgeç"
        onConfirm={jest.fn()}
        onCancel={jest.fn()}
      />,
    );

    const scrim = screen.getByTestId('confirm-scrim', { includeHiddenElements: true });
    expect(scrim.props.accessible).toBe(false);
    expect(scrim.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(scrim.props.accessibilityElementsHidden).toBe(true);
    expect(screen.getByLabelText('Vazgeç')).toBeTruthy();
  });
});
