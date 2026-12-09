import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ParkioApiError } from '@parkio/api-client';
import type { ModerationCase } from '@parkio/types';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import ModerationQueueScreen from '../../../../app/(main)/moderation/index';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { apiClient, moderationApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';
import type { StaffReport } from '../StaffReports';

const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c1';

jest.mock('expo-router', () => ({
  Redirect: () => null,
  useLocalSearchParams: () => ({ id: '0b8f6c3a-0000-4000-8000-0000000000c1' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  moderationApi: {
    getModerationCase: jest.fn(),
    getModerationCases: jest.fn(),
    getModerationAppeals: jest.fn(),
    resolveModerationCase: jest.fn(),
    resolveModerationAppeal: jest.fn(),
    assignModerationCase: jest.fn(),
  },
  parkingApi: { getSpot: jest.fn(), getSpotMediaAccessUrl: jest.fn() },
  apiClient: { get: jest.fn() },
}));

const get = apiClient.get as jest.Mock;

const userCase: ModerationCase = {
  id: CASE_ID,
  targetType: 'USER',
  targetId: '0b8f6c3a-0000-4000-8000-0000000000u1',
  reason: 'SPAM_BEHAVIOR',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 2,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-12-09T09:00:00Z',
  updatedAt: '2026-12-09T09:00:00Z',
  resolvedAt: null,
};

function report(index: number, overrides: Partial<StaffReport> = {}): StaffReport {
  return {
    id: `0b8f6c3a-0000-4000-8000-00000000r00${index}`,
    reporterUserId: '0b8f6c3a-0000-4000-8000-0000000000u2',
    targetType: 'USER',
    targetId: userCase.targetId,
    reason: 'SPAM_BEHAVIOR',
    description: `Synthetic report text ${index}`,
    caseId: CASE_ID,
    createdAt: '2026-12-09T08:00:00Z',
    ...overrides,
  };
}

function renderScreen(ui: React.ReactElement) {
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

function notFoundWithoutCode() {
  return new ParkioApiError(404, {
    code: 'UNKNOWN_ERROR',
    message: 'Not Found',
    traceId: 'trace-old-server',
    timestamp: '2026-12-09T10:00:00Z',
  });
}

/** Staff see what a case was reported for, and the reports that opened no case. */
describe('staff report lists', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useAuthStore.getState().setSession({
      id: '0b8f6c3a-0000-4000-8000-0000000000m1',
      email: 'mod@parkio.test',
      roles: ['MODERATOR'],
      status: 'ACTIVE',
      emailVerified: true,
    } as never);
    (moderationApi.getModerationCase as jest.Mock).mockResolvedValue(userCase);
    (moderationApi.getModerationCases as jest.Mock).mockResolvedValue([]);
  });

  afterEach(() => {
    act(() => useAuthStore.getState().clearSession());
  });

  it('lists the reports behind a case, with their text', async () => {
    get.mockResolvedValue({ data: [report(1), report(2, { reason: 'ABUSE_REPORT', description: null })] });
    renderScreen(<ModerationCaseScreen />);

    expect(await screen.findByText('Synthetic report text 1')).toBeTruthy();
    expect(screen.getByText('Hakaret veya kötüye kullanım')).toBeTruthy();
    expect(screen.getByText('Açıklama yok.')).toBeTruthy();
    expect(get).toHaveBeenCalledWith(`/moderation/cases/${CASE_ID}/reports`, expect.anything());
  });

  it('leaves the section out when the server does not have the endpoint yet', async () => {
    get.mockRejectedValue(notFoundWithoutCode());
    renderScreen(<ModerationCaseScreen />);

    await screen.findByText('Karar');
    await waitFor(() => expect(get).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText('Bildirimler')).toBeNull();
    expect(screen.queryByText('Bildirimler yüklenemedi.')).toBeNull();
  });

  it('lists the reports without a case in their own queue tab', async () => {
    get.mockResolvedValue({
      data: [report(3, { caseId: null, targetType: 'PARKING_SPOT', reason: 'WRONG_LOCATION', reporterUserId: null })],
    });
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByText('Vakasız'));

    expect(await screen.findByText('Yanlış konum')).toBeTruthy();
    expect(screen.getByText('Park yeri')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/moderation/reports', expect.objectContaining({ params: { withoutCase: true } }));
  });
});
