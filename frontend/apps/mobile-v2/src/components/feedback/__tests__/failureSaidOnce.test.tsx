import type { ComponentType } from 'react';
import { act, fireEvent, screen } from '@testing-library/react-native';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { ServerError } from '@parkio/api-client';
import { PageInFront } from '@/components/ui/announce';
import { CaseReportsSection, ReportsWithoutCaseList } from '@/features/moderation/StaffReports';
import { tr, type TranslationKey } from '@/i18n/translations';
import {
  analyticsApi,
  gamificationApi,
  moderationApi,
  notificationsApi,
  parkingApi,
  usersApi,
} from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { listenOnIos, liveRegionOf } from '@/test/screenReader';
import LeaderboardScreen from '../../../../app/(main)/(tabs)/leaderboard';
import MySpotsScreen from '../../../../app/(main)/(tabs)/my-spots';
import ImpactScreen from '../../../../app/(main)/impact';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import ModerationAnalyticsScreen from '../../../../app/(main)/moderation/analytics';
import ModerationQueueScreen from '../../../../app/(main)/moderation/index';
import NotificationsScreen from '../../../../app/(main)/notifications';
import EditProfileScreen from '../../../../app/(main)/profile/edit';
import ParkingHistoryScreen from '../../../../app/(main)/profile/parking-history';
import PreferencesScreen from '../../../../app/(main)/profile/preferences';
import VehicleScreen from '../../../../app/(main)/profile/vehicle';
import ReportsScreen from '../../../../app/(main)/reports';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

const mockCaseId = '0b8f6c3a-0000-4000-8000-0000000000c1';

jest.mock('expo-router', () => ({
  Redirect: () => null,
  useLocalSearchParams: () => ({ id: mockCaseId }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@/services/api', () => {
  const reads = (...names: string[]) => Object.fromEntries(names.map((name) => [name, jest.fn()]));
  return {
    analyticsApi: reads('getAnalyticsOverview'),
    gamificationApi: reads(
      'getLeaderboard',
      'getMyProgress',
      'getMyLevel',
      'getMyPoints',
      'getMyAccessPolicy',
      'getLevels',
    ),
    moderationApi: reads(
      'getMyReports',
      'getCasesAboutMe',
      'getModerationCases',
      'getModerationAppeals',
      'getModerationCase',
      'getCaseReports',
      'getReportsWithoutCase',
    ),
    notificationsApi: reads('getMyNotifications', 'getMyUnreadCount'),
    parkingApi: reads('getMySpots', 'getSpot', 'getParkingSessionHistory'),
    usersApi: reads('getMyProfile', 'getMyPreferences', 'getMyVehicle', 'getSmartReturn'),
  };
});
jest.mock('@/features/spots/useSpotPhoto', () => ({ useSpotPhoto: () => ({ data: null }) }));
jest.mock('@/features/map/hooks', () => ({
  useAccessPolicy: () => ({ data: { searchRadiusMeters: 2500 } }),
  useLocation: () => ({ status: 'unknown', canAskAgain: true, position: null, accuracy: null }),
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));
jest.mock('@/services/productAnalytics', () => ({
  getProductAnalyticsConsent: () => 'denied',
  setProductAnalyticsConsent: jest.fn(async () => undefined),
}));

/** What each read answers when it answers; an empty list for the others. */
const ANSWERS: Record<string, unknown> = {
  getAnalyticsOverview: {
    totalParkingCreated: 4,
    totalParkingVerified: 3,
    totalParkingClaimed: 2,
    totalParkingRejected: 1,
    totalPointsEarned: 40,
    totalLevelUps: 1,
    totalNotificationsCreated: 5,
  },
  getMyProgress: { userId: 'u1', totalPoints: 30, currentLevel: 1, updatedAt: '2026-12-24T09:00:00Z' },
  getMyLevel: {
    userId: 'u1',
    currentLevel: 2,
    totalPoints: 120,
    currentLevelMinPoints: 100,
    nextLevelMinPoints: 250,
    pointsToNextLevel: 130,
  },
  getMyPoints: { userId: 'u1', totalPoints: 120, recentTransactions: [] },
  getMyAccessPolicy: {
    currentLevel: 2,
    searchRadiusMeters: 1200,
    resultLimit: 20,
    dailyViewLimit: 40,
    verifiedSpotPriority: false,
    notificationPriority: false,
  },
  getModerationCase: {
    id: mockCaseId,
    targetType: 'USER',
    targetId: '0b8f6c3a-0000-4000-8000-0000000000u1',
    reason: 'SPAM',
    severity: 'MEDIUM',
    status: 'OPEN',
    assignedModeratorId: null,
    reportCount: 1,
    resolutionAction: null,
    resolutionNote: null,
    openedAt: '2026-12-24T09:00:00Z',
    updatedAt: '2026-12-24T09:00:00Z',
    resolvedAt: null,
  },
  getMyUnreadCount: { count: 0 },
  getParkingSessionHistory: { items: [], nextCursor: null },
  getMyProfile: { displayName: 'Deneme', phoneNumber: null, city: null },
  getMyPreferences: { preferredRadiusMeters: 1200, notificationsEnabled: true, preferredLocale: 'tr' },
  getMyVehicle: { vehicleType: null, plate: null },
  getSmartReturn: {
    enabled: false,
    homeLatitude: null,
    homeLongitude: null,
    homeLabel: null,
    defaultReturnTime: null,
    reminderLeadMinutes: 30,
    lastPromptDate: null,
    todayStatus: 'UNKNOWN',
    todayExpectedReturnAt: null,
    todayReturnCheckCompletedAt: null,
    todayNotificationSentAt: null,
  },
};
const answerOf = (read: string) => ANSWERS[read] ?? [];
const reads = {
  ...analyticsApi,
  ...gamificationApi,
  ...moderationApi,
  ...notificationsApi,
  ...parkingApi,
  ...usersApi,
} as unknown as Record<string, jest.Mock>;

const LOADED = tr['common.loaded'];
const down = (traceId = 't') =>
  new ServerError(503, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'x',
    traceId,
    timestamp: '2026-12-24T09:00:00Z',
  });
const fails = (read: string) => reads[read]!.mockImplementation(async () => Promise.reject(down()));

/** An answer is there after the first timer, and reaches the page with a timer that it starts then. */
const answered = () =>
  act(async () => {
    for (let timer = 0; timer < 3; timer += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  });
/** As a timer of the page does, and coming back to the app or to a connection. */
async function askAgain(client: QueryClient) {
  act(() => {
    client.refetchQueries({ predicate: (query) => query.state.data === undefined }).catch(() => undefined);
  });
  await answered();
}

let said: () => string[] = () => [];
beforeEach(() => {
  for (const [name, read] of Object.entries(reads)) read.mockReset().mockResolvedValue(answerOf(name));
  act(() =>
    useAuthStore.getState().setSession({
      id: 'u1',
      email: 'staff@parkio.test',
      roles: ['ADMIN', 'MODERATOR'],
      status: 'ACTIVE',
      emailVerified: true,
    } as never),
  );
  said = listenOnIos();
});
afterEach(() => {
  act(() => {
    onlineManager.setOnline(true);
    useAuthStore.getState().clearSession();
  });
  jest.restoreAllMocks();
});

const CaseReports = () => <CaseReportsSection caseId={mockCaseId} />;

type Place = [name: string, View: ComponentType, reads: string[], title: TranslationKey, tab?: TranslationKey];
const PLACES: Place[] = [
  ['the ranking', LeaderboardScreen, ['getLeaderboard'], 'leaderboard.error'],
  ['my spots', MySpotsScreen, ['getMySpots'], 'mySpots.loadError'],
  ['the notices', NotificationsScreen, ['getMyNotifications'], 'notifications.loadError'],
  ['the level', ImpactScreen, ['getMyLevel', 'getMyAccessPolicy'], 'impact.error'],
  ['the points', ImpactScreen, ['getMyPoints'], 'impact.recent.error'],
  ['the level and the points', ImpactScreen, ['getMyLevel', 'getMyAccessPolicy', 'getMyPoints'], 'impact.error'],
  ['the reports sent', ReportsScreen, ['getMyReports'], 'reports.sent.loadError'],
  ['the decisions', ReportsScreen, ['getCasesAboutMe'], 'reports.decisions.error', 'reports.tab.penalties'],
  ['the account', EditProfileScreen, ['getMyProfile'], 'profile.account.loadError'],
  ['the preferences', PreferencesScreen, ['getMyPreferences'], 'profile.prefs.loadError'],
  ['the vehicle', VehicleScreen, ['getMyVehicle'], 'profile.vehicle.loadError'],
  ['the history', ParkingHistoryScreen, ['getParkingSessionHistory'], 'parkingSession.history.error'],
  ['Smart Return', SmartReturnScreen, ['getSmartReturn'], 'smartReturn.loadError'],
  ['the cases', ModerationQueueScreen, ['getModerationCases'], 'mod.loadError'],
  ['the appeals', ModerationQueueScreen, ['getModerationAppeals'], 'mod.appeals.loadError', 'mod.appeals.title'],
  ['a case', ModerationCaseScreen, ['getModerationCase'], 'mod.case.loadError'],
  ['the reports of a case', CaseReports, ['getCaseReports'], 'mod.reports.loadError'],
  ['the reports without a case', ReportsWithoutCaseList, ['getReportsWithoutCase'], 'mod.reports.loadError'],
  ['the figures', ModerationAnalyticsScreen, ['getAnalyticsOverview'], 'mod.analytics.loadError'],
];

/** A screen reader heard nothing of it: the grey boxes went, and other words stood in their place. */
describe('content that does not load', () => {
  it.each(PLACES)('is said once for %s, and that it has come', async (...[, View, failing, title, tab]) => {
    failing.forEach(fails);
    const { queryClient } = renderWithProviders(<View />);
    await answered();
    if (tab) fireEvent.press(screen.getByLabelText(tr[tab]));
    await answered();
    const failure = tr[title];
    expect(liveRegionOf(screen.getByText(failure))).not.toBeNull();
    expect(said()).toEqual([failure]);

    // Asked again by itself: the message stays meanwhile, and is no news when it fails again.
    const refuse: ((error: unknown) => void)[] = [];
    for (const read of failing) {
      reads[read]!.mockImplementation(() => new Promise((_resolve, reject) => refuse.push(reject)));
    }
    await askAgain(queryClient);
    expect(refuse).toHaveLength(failing.length);
    expect(screen.getByText(failure)).toBeOnTheScreen();
    await act(async () => refuse.forEach((reject) => reject(down())));
    await answered();
    expect(said()).toEqual([failure]);

    for (const read of failing) reads[read]!.mockResolvedValue(answerOf(read));
    await askAgain(queryClient);
    expect(screen.queryByText(failure)).toBeNull();
    expect(said()).toEqual([failure, LOADED]);
  });

  it('is said again when another try brings no more', async () => {
    fails('getMyNotifications');
    renderWithProviders(<NotificationsScreen />);
    await answered();
    let refuse: (error: unknown) => void = () => undefined;
    reads.getMyNotifications!.mockReturnValue(new Promise((_resolve, reject) => (refuse = reject)));
    fireEvent.press(screen.getByLabelText(tr['common.retry']));
    await answered();
    expect(screen.queryByText(tr['notifications.loadError'])).toBeNull();

    await act(async () => refuse(down()));
    await answered();
    expect(said()).toEqual([tr['notifications.loadError'], tr['notifications.loadError']]);
  });

  it('shows the words of the newest failure, also while it asks again', async () => {
    fails('getMyNotifications');
    const { queryClient } = renderWithProviders(<NotificationsScreen />);
    await answered();
    reads.getMyNotifications!.mockRejectedValue(down('second'));
    await askAgain(queryClient);
    expect(screen.getByText(/Hata kodu: second/)).toBeOnTheScreen();
    reads.getMyNotifications!.mockReturnValue(new Promise(() => undefined));
    await askAgain(queryClient);
    expect(screen.getByText(/Hata kodu: second/)).toBeOnTheScreen();
    expect(said()).toEqual([tr['notifications.loadError']]);
  });

  it('adds to the pill without a connection what the pill does not say', async () => {
    act(() => onlineManager.setOnline(false));
    renderWithProviders(<NotificationsScreen />);
    await answered();
    expect(liveRegionOf(screen.getByText(tr['common.offline']))).toBeNull();
    expect(liveRegionOf(screen.getByText(tr['common.offlineLoad']))).not.toBeNull();
    expect(said()).toEqual([tr['common.offlineLoad']]);

    await act(async () => onlineManager.setOnline(true));
    await answered();
    expect(said()).toEqual([tr['common.offlineLoad'], LOADED]);
  });

  it('says the failure that comes after the time without a connection', async () => {
    act(() => onlineManager.setOnline(false));
    renderWithProviders(<NotificationsScreen />);
    await answered();
    fails('getMyNotifications');
    await act(async () => onlineManager.setOnline(true));
    await answered();
    expect(said()).toEqual([tr['common.offlineLoad'], tr['notifications.loadError']]);
  });
});

describe('content that comes', () => {
  it('is no news the first time', async () => {
    renderWithProviders(<NotificationsScreen />);
    await answered();
    expect(screen.getByText(tr['notifications.empty'])).toBeOnTheScreen();
    expect(said()).toEqual([]);
  });

  it('is waited for again when it is taken away', async () => {
    const { queryClient } = renderWithProviders(<NotificationsScreen />);
    await answered();
    reads.getMyNotifications!.mockImplementation(() => new Promise(() => undefined));
    act(() => {
      queryClient.resetQueries().catch(() => undefined);
    });
    await answered();
    expect(screen.queryByText(tr['notifications.empty'])).toBeNull();
  });

  it('is no news behind another tab', async () => {
    fails('getCasesAboutMe');
    const { queryClient } = renderWithProviders(<ReportsScreen />);
    await answered();
    reads.getCasesAboutMe!.mockResolvedValue([]);
    await askAgain(queryClient);
    fireEvent.press(screen.getByLabelText(tr['reports.tab.penalties']));
    expect(screen.getByText(tr['reports.penalties.empty'])).toBeOnTheScreen();
    expect(said()).toEqual([]);
  });

  it.each<[string, ComponentType, string, TranslationKey, TranslationKey]>([
    ['reports sent', ReportsScreen, 'getMyReports', 'reports.sent.loadError', 'reports.tab.penalties'],
    ['cases', ModerationQueueScreen, 'getModerationCases', 'mod.loadError', 'mod.appeals.title'],
  ])('is no news of the %s once another tab has taken their place', async (_what, View, read, title, tab) => {
    fails(read);
    const { queryClient } = renderWithProviders(<View />);
    await answered();
    fireEvent.press(screen.getByLabelText(tr[tab]));
    await answered();
    reads[read]!.mockClear().mockResolvedValue([]);
    await askAgain(queryClient);
    expect(reads[read]).toHaveBeenCalledTimes(1);
    expect(said()).toEqual([tr[title]]);
  });

  it('is no news after a press on another filter, which takes the failure of the first away', async () => {
    let answer: (cases: unknown[]) => void = () => undefined;
    reads.getModerationCases!.mockImplementation((status: string) =>
      status === 'OPEN' ? Promise.reject(down()) : new Promise((resolve) => (answer = resolve)),
    );
    renderWithProviders(<ModerationQueueScreen />);
    await answered();
    expect(screen.getByText(tr['mod.loadError'])).toBeOnTheScreen();
    fireEvent.press(screen.getByText(tr['mod.filter.RESOLVED']));
    await answered();
    expect(screen.queryByText(tr['mod.loadError'])).toBeNull();
    await act(async () => answer([]));
    await answered();
    expect(screen.getByText(tr['mod.empty'])).toBeOnTheScreen();
    expect(said()).toEqual([tr['mod.loadError']]);
  });

  it('is no news under another page', async () => {
    fails('getMyNotifications');
    const page = (inFront: boolean) => (
      <PageInFront.Provider value={inFront}>
        <NotificationsScreen />
      </PageInFront.Provider>
    );
    const { queryClient, rerender } = renderWithProviders(page(true));
    await answered();
    rerender(page(false));
    reads.getMyNotifications!.mockResolvedValue([]);
    await askAgain(queryClient);
    rerender(page(true));
    expect(screen.getByText(tr['notifications.empty'])).toBeOnTheScreen();
    expect(said()).toEqual([tr['notifications.loadError']]);
  });
});
