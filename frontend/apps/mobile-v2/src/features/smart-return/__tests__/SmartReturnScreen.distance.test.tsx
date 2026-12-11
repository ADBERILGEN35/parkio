import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { SmartReturnSettings, UserPreference } from '@parkio/types';
import { en, tr } from '@/i18n/translations';
import { renderWithProviders } from '@/test/renderWithProviders';
import * as api from '@/services/api';
import SmartReturnScreen from '../../../../app/(main)/smart-return';
import PreferencesScreen from '../../../../app/(main)/profile/preferences';

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'development',
    isProductionLike: false,
    apiBaseUrl: 'http://localhost:8080/api/v1',
    features: { smartReturn: true, municipalDiscovery: false, smartParkingAssistant: false },
  },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));

jest.mock('@/services/api', () => ({
  usersApi: {
    getSmartReturn: jest.fn(),
    updateSmartReturnSettings: jest.fn(),
    getMyPreferences: jest.fn(),
    updateMyPreferences: jest.fn(),
  },
}));

jest.mock('@/features/map/MapSurface', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const ReactNative = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MapSurface: ReactLocal.forwardRef(() => <ReactNative.View testID="map-surface" />),
  };
});

// A level whose map search reaches 600 m: the Smart Return distance is not capped by it (D-H1).
jest.mock('@/features/map/hooks', () => ({
  useAccessPolicy: () => ({ data: { searchRadiusMeters: 600 } }),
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

jest.mock('@/services/productAnalytics', () => ({
  getProductAnalyticsConsent: () => 'denied',
  setProductAnalyticsConsent: jest.fn(async () => undefined),
}));

const usersApi = api.usersApi as unknown as Record<string, jest.Mock>;

const smartReturn: SmartReturnSettings = {
  enabled: true,
  homeLatitude: 41.0,
  homeLongitude: 29.0,
  homeLabel: 'Ev',
  defaultReturnTime: '18:30:00',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
};

function preferences(preferredRadiusMeters: number): UserPreference {
  return { preferredRadiusMeters, notificationsEnabled: true, preferredLocale: 'tr' };
}

function distanceChips() {
  return screen
    .getAllByRole('button')
    .filter((button) => /^\d+(,\d+)? (m|km)$/.test(String(button.props.accessibilityLabel ?? '')));
}

/**
 * D-H1: the stored "preferred radius" is the distance Smart Return searches around home and nothing
 * else. It is set next to the Smart Return settings under that name, from the same presets as the
 * web plus the stored value, and no level caps it (the server has no such cap).
 */
describe('Smart Return search distance', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    usersApi.getSmartReturn.mockResolvedValue(smartReturn);
    usersApi.updateMyPreferences.mockImplementation(async (body: Partial<UserPreference>) => ({
      ...preferences(1000),
      ...body,
    }));
  });

  it('is offered on the Smart Return screen under its name, with the presets and the stored value', async () => {
    usersApi.getMyPreferences.mockResolvedValue(preferences(1200));
    renderWithProviders(<SmartReturnScreen />);

    expect(await screen.findByText('Akıllı Dönüş arama mesafesi')).toBeTruthy();
    // The distance is around the home, not the home's own spots.
    expect(
      screen.getByText('Dönüş saatinize yakın, evinizin çevresinde bu mesafe içindeki boş park yerlerini ararız.'),
    ).toBeTruthy();
    await waitFor(() => expect(distanceChips()).toHaveLength(6));
    expect(distanceChips().map((chip) => chip.props.accessibilityLabel)).toEqual([
      '300 m',
      '600 m',
      '1 km',
      '1,2 km',
      '1,5 km',
      '2,5 km',
    ]);
    expect(screen.getByRole('button', { name: '1,2 km' }).props.accessibilityState).toEqual({
      selected: true,
      disabled: false,
    });
    // No level cap: a level that searches 600 m on the map can still choose 2.5 km here.
    expect(screen.getByRole('button', { name: '2,5 km' }).props.accessibilityState.disabled).toBe(false);
  });

  it('shows only the presets when the stored value is one of them', async () => {
    usersApi.getMyPreferences.mockResolvedValue(preferences(1000));
    renderWithProviders(<SmartReturnScreen />);

    await waitFor(() => expect(distanceChips()).toHaveLength(5));
    expect(screen.getByRole('button', { name: '1 km' }).props.accessibilityState.selected).toBe(true);
  });

  it('keeps a stored value that is not a round distance exactly', async () => {
    usersApi.getMyPreferences.mockResolvedValue(preferences(1250));
    renderWithProviders(<SmartReturnScreen />);

    await waitFor(() => expect(distanceChips()).toHaveLength(6));
    expect(screen.getByRole('button', { name: '1250 m' }).props.accessibilityState.selected).toBe(true);
  });

  it('saves a chosen distance as the preferred radius', async () => {
    usersApi.getMyPreferences.mockResolvedValue(preferences(1000));
    renderWithProviders(<SmartReturnScreen />);

    fireEvent.press(await screen.findByRole('button', { name: '2,5 km' }));

    await waitFor(() => expect(usersApi.updateMyPreferences).toHaveBeenCalledWith({ preferredRadiusMeters: 2500 }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '2,5 km' }).props.accessibilityState.selected).toBe(true),
    );
  });

  it('says so when the distance cannot be saved', async () => {
    usersApi.getMyPreferences.mockResolvedValue(preferences(1000));
    usersApi.updateMyPreferences.mockRejectedValue(new Error('offline'));
    renderWithProviders(<SmartReturnScreen />);

    fireEvent.press(await screen.findByRole('button', { name: '600 m' }));

    await waitFor(() => expect(mockToast).toHaveBeenCalledWith(expect.any(String), 'error'));
    expect(screen.getByRole('button', { name: '1 km' }).props.accessibilityState.selected).toBe(true);
  });

  it('is no longer offered as a "preferred search radius" in the notification preferences', async () => {
    usersApi.getMyPreferences.mockResolvedValue(preferences(1200));
    renderWithProviders(<PreferencesScreen />);

    expect(await screen.findByText(tr['profile.prefs.enabled'])).toBeTruthy();
    expect(screen.queryByText('Tercih edilen arama yarıçapı')).toBeNull();
    expect(distanceChips()).toHaveLength(0);
  });

  it('reads the same in English', () => {
    expect(en['smartReturn.distance']).toBe('Smart Return search distance');
  });
});
