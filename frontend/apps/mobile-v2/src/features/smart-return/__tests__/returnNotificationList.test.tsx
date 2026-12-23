import { fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import type { AppNotification } from '@parkio/types';
import NotificationsScreen from '../../../../app/(main)/notifications';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { notificationsApi } from '@/services/api';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: {
    getMyNotifications: jest.fn(),
    markRead: jest.fn(),
  },
}));

const getMyNotifications = notificationsApi.getMyNotifications as jest.Mock;
const markRead = notificationsApi.markRead as jest.Mock;

function renderScreen(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
  return render(
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 0, y: 0, width: 390, height: 844 },
        insets: { top: 0, left: 0, right: 0, bottom: 0 },
      }}
    >
      <ThemeProvider>
        <LocaleProvider>
          <ToastProvider>
            <QueryClientProvider client={client}>{ui}</QueryClientProvider>
          </ToastProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}

/** #780: the return notification opens the map on the return outcome, ahead of the morning prompt. */
describe('the Smart Return return notification in the list', () => {
  const returnNotification: AppNotification = {
    id: 'n-return',
    type: 'SMART_RETURN_AVAILABLE',
    channel: 'IN_APP',
    title: 'Park yeri olabilir',
    body: 'Evinizin yakınında park yeri olabilir.',
    metadata: { messageKey: 'smartReturnAvailable', action: 'SMART_RETURN_MAP', deeplink: '/map?smartReturn=1' },
    status: 'SENT',
    createdAt: '2026-12-02T05:10:00Z',
    readAt: null,
  };

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('opens the map on the return outcome', async () => {
    getMyNotifications.mockResolvedValue([returnNotification]);
    markRead.mockResolvedValue({ ...returnNotification, status: 'READ' });
    renderScreen(<NotificationsScreen />);

    fireEvent.press(await screen.findByLabelText(/^Park yeri olabilir\. ./));

    expect(mockPush).toHaveBeenCalledWith('/(main)/(tabs)/map?smartReturn=1');
  });
});
