import { fireEvent, waitFor } from '@testing-library/react-native';
import type { SmartReturnSettings } from '@parkio/types';
import { renderWithProviders } from '@/test/renderWithProviders';
import * as api from '@/services/api';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: false, smartParkingAssistant: false },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  usersApi: {
    getSmartReturn: jest.fn(),
    updateSmartReturnSettings: jest.fn(),
    smartReturnLeftByCar: jest.fn(),
    smartReturnNotByCar: jest.fn(),
    updateSmartReturnTime: jest.fn(),
    cancelSmartReturnToday: jest.fn(),
  },
}));

jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MapSurface: ReactLocal.forwardRef(() => <ReactNative.View testID="map-surface" />),
  };
});

jest.mock('@/features/map/hooks', () => ({
  useLocation: () => ({
    status: 'granted',
    canAskAgain: true,
    getCanAskAgain: () => true,
    position: null,
    accuracy: null,
    request: jest.fn(async () => null),
    refresh: jest.fn(async () => null),
  }),
}));


const mockToast = jest.fn();
jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (message: string, tone?: string) => mockToast(message, tone) }),
}));

const usersApi = api.usersApi as unknown as Record<string, jest.Mock>;

const settings = (overrides: Partial<SmartReturnSettings> = {}): SmartReturnSettings => ({
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Ev',
  defaultReturnTime: '18:30:00',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
  ...overrides,
});

async function renderScreen(initial: SmartReturnSettings) {
  usersApi.getSmartReturn.mockResolvedValue(initial);
  const view = renderWithProviders(<SmartReturnScreen />);
  await view.findByText("Akıllı Dönüş'ü kullan");
  return view;
}

const unset = { enabled: false, homeLatitude: null, homeLongitude: null, homeLabel: null } as const;

describe('Smart Return screen: deleting the home location', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.useFakeTimers({ now: new Date(2026, 10, 30, 8, 0, 0) });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('offers no delete without a stored home', async () => {
    const view = await renderScreen(settings(unset));

    expect(view.getByText('Henüz ayarlanmadı')).toBeTruthy();
    expect(view.queryByText('Ev konumunu sil')).toBeNull();
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    const view = await renderScreen(settings());

    fireEvent.press(view.getByText('Ev konumunu sil'));
    expect(view.getByText('Ev konumunuz silinsin mi?')).toBeTruthy();
    fireEvent.press(view.getByText('Vazgeç'));

    expect(usersApi.updateSmartReturnSettings).not.toHaveBeenCalled();
    expect(view.getByText('Ev')).toBeTruthy();
  });

  it('deletes the home after confirmation and asks for one when turned on again', async () => {
    usersApi.updateSmartReturnSettings.mockResolvedValue(settings(unset));
    const view = await renderScreen(settings());

    fireEvent.press(view.getByText('Ev konumunu sil'));
    fireEvent.press(view.getByText('Sil'));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith('Ev konumunuz silindi.', 'success'));
    expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1);
    expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledWith({ enabled: false, clearHome: true });
    expect(view.getByText('Henüz ayarlanmadı')).toBeTruthy();
    expect(view.queryByText('Ev konumunu sil')).toBeNull();

    fireEvent.press(view.getByRole('switch'));
    expect(mockToast).toHaveBeenLastCalledWith('Önce ev konumunuzu ayarlayın.', undefined);
    expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1);
  });

  it('does not say deleted when the answer still carries the home', async () => {
    // A server older than the clearHome field turns the feature off and keeps the home.
    usersApi.updateSmartReturnSettings.mockResolvedValue(settings({ enabled: false }));
    const view = await renderScreen(settings());

    fireEvent.press(view.getByText('Ev konumunu sil'));
    fireEvent.press(view.getByText('Sil'));

    await waitFor(() =>
      expect(mockToast).toHaveBeenCalledWith(
        'Ev konumunuz silinemedi; Akıllı Dönüş kapatıldı. Silmeyi daha sonra tekrar deneyin.',
        'error',
      ),
    );
    expect(mockToast).not.toHaveBeenCalledWith('Ev konumunuz silindi.', expect.anything());
    expect(view.getByText('Ev konumunu sil')).toBeTruthy();
  });

  it('keeps the home when the feature is only turned off', async () => {
    usersApi.updateSmartReturnSettings.mockResolvedValue(settings({ enabled: false }));
    const view = await renderScreen(settings());

    fireEvent.press(view.getByRole('switch'));

    await waitFor(() => expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledTimes(1));
    expect(usersApi.updateSmartReturnSettings).toHaveBeenCalledWith({ enabled: false });
  });
});
