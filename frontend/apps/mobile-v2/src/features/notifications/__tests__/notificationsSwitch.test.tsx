import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import PreferencesScreen from '../../../../app/(main)/profile/preferences';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { usersApi } from '@/services/api';

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  usersApi: {
    getMyPreferences: jest.fn(),
    updateMyPreferences: jest.fn(),
  },
}));

const mockPermission = jest.fn();
jest.mock('@/services/pushNotifications', () => ({
  readPushPermission: async () => mockPermission(),
  requestPushPermissions: jest.fn(async () => undefined),
  registerForPushNotifications: jest.fn(async () => null),
}));

jest.mock('@/features/map/hooks', () => ({
  useAccessPolicy: () => ({ data: { searchRadiusMeters: 2500 } }),
}));

jest.mock('@/services/productAnalytics', () => ({
  getProductAnalyticsConsent: () => 'denied',
  setProductAnalyticsConsent: jest.fn(async () => undefined),
}));

const getMyPreferences = usersApi.getMyPreferences as jest.Mock;
const updateMyPreferences = usersApi.updateMyPreferences as jest.Mock;

function renderScreen() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <ToastProvider>
            <QueryClientProvider client={client}>{children}</QueryClientProvider>
          </ToastProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
  return render(<PreferencesScreen />, { wrapper });
}

/**
 * #666: the switch writes user-service's notificationsEnabled, which notification-service reads
 * before every push: the one on/off source for push. D-H6: it is named for what it stops ("Anlık
 * bildirimler"); the in-app list, the record of decisions and appeals, is never switched off.
 */
describe('notifications switch', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    const preferences = { preferredRadiusMeters: 1200, notificationsEnabled: true, preferredLocale: 'tr' };
    mockPermission.mockReturnValue('granted');
    getMyPreferences.mockResolvedValue(preferences);
    updateMyPreferences.mockImplementation(async (body: object) => ({ ...preferences, ...body }));
  });

  it('turning it off saves notificationsEnabled: false', async () => {
    renderScreen();

    fireEvent.press(await screen.findByLabelText('Anlık bildirimler'));

    await waitFor(() => expect(updateMyPreferences).toHaveBeenCalledWith({ notificationsEnabled: false }));
  });

  it('says under it that the phone itself refuses them, while they are wanted', async () => {
    const refused = "Telefonunuz Parkio'nun bildirim göstermesine izin vermiyor.";
    mockPermission.mockReturnValue('askable');
    renderScreen();
    expect(await screen.findByText(refused)).toBeOnTheScreen();

    fireEvent.press(screen.getByLabelText('Anlık bildirimler'));
    await waitFor(() => expect(screen.queryByText(refused)).not.toBeOnTheScreen());
  });

  it('says it stops every push notification, Smart Return included, and never the in-app list', async () => {
    renderScreen();

    expect(await screen.findByText('Anlık bildirimler')).toBeTruthy();
    expect(screen.queryByText('Bildirimler')).toBeNull();
    expect(
      screen.getByText(
        'Kapalıyken telefonunuza hiçbir anlık bildirim gönderilmez; Akıllı Dönüş hatırlatmaları da durur. Uygulamadaki bildirim listesi her zaman açık kalır.',
      ),
    ).toBeTruthy();
  });
});
