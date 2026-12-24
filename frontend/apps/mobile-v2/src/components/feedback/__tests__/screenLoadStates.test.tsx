import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import type { ReactElement, ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { queryScreenState } from '@/components/feedback/QueryFailureState';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { useAuthStore } from '@/state/authStore';
import {
  analyticsApi,
  moderationApi,
  notificationsApi,
  parkingApi,
  usersApi,
} from '@/services/api';
import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import ModerationAnalyticsScreen from '../../../../app/(main)/moderation/analytics';
import ModerationQueueScreen from '../../../../app/(main)/moderation/index';
import NotificationsScreen from '../../../../app/(main)/notifications';
import PreferencesScreen from '../../../../app/(main)/profile/preferences';
import ReportsScreen from '../../../../app/(main)/reports';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

jest.mock('expo-router', () => ({
  Redirect: () => null,
  useLocalSearchParams: () => ({ id: '0b8f6c3a-0000-4000-8000-0000000000c1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useFocusEffect: jest.fn(),
}));

jest.mock('@/services/api', () => ({
  notificationsApi: {
    getMyNotifications: jest.fn(),
    // The notifications screen also reads the unread count; these states are about its list.
    getMyUnreadCount: jest.fn(async () => ({ count: 0 })),
    markRead: jest.fn(),
    markAllRead: jest.fn(),
  },
  moderationApi: {
    getMyReports: jest.fn(),
    getCasesAboutMe: jest.fn(),
    getModerationCases: jest.fn(),
    getModerationAppeals: jest.fn(),
    getModerationCase: jest.fn(),
    createAppeal: jest.fn(),
  },
  analyticsApi: { getAnalyticsOverview: jest.fn() },
  usersApi: {
    getMyPreferences: jest.fn(),
    updateMyPreferences: jest.fn(),
    getSmartReturn: jest.fn(),
  },
  parkingApi: { getMySpots: jest.fn(), getSpot: jest.fn() },
}));

jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/hooks', () => ({
  useAccessPolicy: () => ({ data: { searchRadiusMeters: 2500 } }),
  useLocation: () => ({ status: 'unknown', canAskAgain: true, position: null, accuracy: null }),
}));
// The Smart Return home picker draws a WebView map, which has no native module under Jest.
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/services/productAnalytics', () => ({
  getProductAnalyticsConsent: () => 'denied',
  setProductAnalyticsConsent: jest.fn(async () => undefined),
}));

const RETRY = 'Tekrar dene';

function renderScreen(ui: ReactElement) {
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
  return render(ui, { wrapper });
}

function signInAs(roles: string[]) {
  useAuthStore.getState().setSession({
    id: '0b8f6c3a-0000-4000-8000-0000000000m1',
    email: 'staff@parkio.test',
    roles,
    status: 'ACTIVE',
    emailVerified: true,
  } as never);
}

const failure = () => new Error('boom');

describe('queryScreenState (#677)', () => {
  it('shows data when there is some, even after a failed refetch', () => {
    expect(queryScreenState({ data: [], isError: true, fetchStatus: 'idle' })).toBe('ready');
  });

  it('tells an error, an offline start and loading apart', () => {
    expect(queryScreenState({ data: undefined, isError: true, fetchStatus: 'idle' })).toBe('error');
    expect(queryScreenState({ data: undefined, isError: false, fetchStatus: 'paused' })).toBe('offline');
    expect(queryScreenState({ data: undefined, isError: false, fetchStatus: 'fetching' })).toBe('loading');
  });
});

/** Each screen of #677 shows its load error with a retry, never its empty state or a skeleton. */
describe('error branch of each screen (#677)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  afterEach(() => {
    act(() => useAuthStore.getState().clearSession());
  });

  it('notifications', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockRejectedValueOnce(failure()).mockResolvedValue([]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Bildirimleriniz yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText('Bildirim yok — her şey sakin.')).toBeNull();
    fireEvent.press(screen.getByLabelText(RETRY));
    expect(await screen.findByText('Bildirim yok — her şey sakin.')).toBeTruthy();
  });

  it('reports, sent tab', async () => {
    (moderationApi.getMyReports as jest.Mock).mockRejectedValue(failure());
    (moderationApi.getCasesAboutMe as jest.Mock).mockResolvedValue([]);
    renderScreen(<ReportsScreen />);

    expect(await screen.findByText('Gönderdiğiniz raporlar yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText('Henüz rapor göndermediniz.')).toBeNull();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });

  it('reports, penalties tab (the decisions about the user)', async () => {
    (moderationApi.getMyReports as jest.Mock).mockResolvedValue([]);
    (moderationApi.getCasesAboutMe as jest.Mock).mockRejectedValue(failure());
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));

    expect(await screen.findByText('Hakkınızdaki kararlar yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText(tr['reports.penalties.empty'])).toBeNull();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });

  it('moderation queue, cases', async () => {
    signInAs(['MODERATOR']);
    (moderationApi.getModerationCases as jest.Mock).mockRejectedValue(failure());
    renderScreen(<ModerationQueueScreen />);

    expect(await screen.findByText('Vakalar yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText('Bu durumda vaka yok.')).toBeNull();
  });

  it('moderation queue, appeals', async () => {
    signInAs(['MODERATOR']);
    (moderationApi.getModerationCases as jest.Mock).mockResolvedValue([]);
    (moderationApi.getModerationAppeals as jest.Mock).mockRejectedValue(failure());
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByLabelText('İtirazlar'));

    expect(await screen.findByText('İtirazlar yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText('Bekleyen itiraz yok.')).toBeNull();
  });

  it('moderation case', async () => {
    signInAs(['MODERATOR']);
    (moderationApi.getModerationCase as jest.Mock).mockRejectedValue(failure());
    renderScreen(<ModerationCaseScreen />);

    expect(await screen.findByText('Vaka yüklenemedi.')).toBeTruthy();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });

  it('analytics', async () => {
    signInAs(['ADMIN']);
    (analyticsApi.getAnalyticsOverview as jest.Mock).mockRejectedValue(failure());
    renderScreen(<ModerationAnalyticsScreen />);

    expect(await screen.findByText('Analitik verileri yüklenemedi.')).toBeTruthy();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });

  it('notification preferences', async () => {
    (usersApi.getMyPreferences as jest.Mock).mockRejectedValue(failure());
    renderScreen(<PreferencesScreen />);

    expect(await screen.findByText('Tercihleriniz yüklenemedi.')).toBeTruthy();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });

  it('my spots', async () => {
    (parkingApi.getMySpots as jest.Mock).mockRejectedValue(failure());
    renderScreen(<MySpotsScreen />);

    expect(await screen.findByText('Park yerleriniz yüklenemedi.')).toBeTruthy();
    expect(screen.queryByText('Henüz park yeri paylaşmadınız.')).toBeNull();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });

  it('smart return', async () => {
    (usersApi.getSmartReturn as jest.Mock).mockRejectedValue(failure());
    renderScreen(<SmartReturnScreen />);

    expect(await screen.findByText('Akıllı Dönüş ayarlarınız yüklenemedi.')).toBeTruthy();
    expect(screen.getByLabelText(RETRY)).toBeTruthy();
  });
});

/** A screen opened without a connection says so instead of looking empty or loading forever. */
describe('offline start (#677)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    act(() => onlineManager.setOnline(false));
  });

  afterEach(() => {
    act(() => onlineManager.setOnline(true));
  });

  it('notifications show offline, then load when the connection returns', async () => {
    (notificationsApi.getMyNotifications as jest.Mock).mockResolvedValue([]);
    renderScreen(<NotificationsScreen />);

    expect(await screen.findByText('Bağlantı yok')).toBeTruthy();
    expect(screen.queryByText('Bildirim yok — her şey sakin.')).toBeNull();
    expect(notificationsApi.getMyNotifications).not.toHaveBeenCalled();

    act(() => onlineManager.setOnline(true));

    expect(await screen.findByText('Bildirim yok — her şey sakin.')).toBeTruthy();
  });

  it('the decisions about the user show offline instead of "no penalties"', async () => {
    (moderationApi.getMyReports as jest.Mock).mockResolvedValue([]);
    (moderationApi.getCasesAboutMe as jest.Mock).mockResolvedValue([]);
    renderScreen(<ReportsScreen />);

    fireEvent.press(screen.getByLabelText('Kararlar ve itirazlar'));

    expect(await screen.findByText('Bağlantı yok')).toBeTruthy();
    expect(screen.queryByText(tr['reports.penalties.empty'])).toBeNull();
  });

  it('my spots show offline instead of "no spots yet"', async () => {
    (parkingApi.getMySpots as jest.Mock).mockResolvedValue([]);
    renderScreen(<MySpotsScreen />);

    expect(await screen.findByText('Bağlantı yok')).toBeTruthy();
    expect(screen.queryByText('Henüz park yeri paylaşmadınız.')).toBeNull();
  });

  it('preferences show offline instead of an endless skeleton', async () => {
    (usersApi.getMyPreferences as jest.Mock).mockResolvedValue({
      preferredRadiusMeters: 1200,
      notificationsEnabled: true,
      preferredLocale: 'tr',
    });
    renderScreen(<PreferencesScreen />);

    expect(
      await screen.findByText('Çevrimdışıyken yüklenemiyor. Bağlantınız gelince kendiliğinden yenilenir.'),
    ).toBeTruthy();
  });
});
