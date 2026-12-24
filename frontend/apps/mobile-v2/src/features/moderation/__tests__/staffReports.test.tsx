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
import { STAFF_REPORTS_PAGE_SIZE, type StaffReport } from '../StaffReports';

const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c1';

const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  Redirect: () => null,
  useLocalSearchParams: () => ({ id: '0b8f6c3a-0000-4000-8000-0000000000c1' }),
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

// The report reads are the api-client's own methods over a stubbed transport, so the requests the
// screens send are checked as they leave the app.
jest.mock('@/services/api', () => {
  const { createModerationApi } = jest.requireActual('@parkio/api-client');
  const apiClient = { get: jest.fn() };
  const reads = createModerationApi(apiClient);
  return {
    moderationApi: {
      getModerationCase: jest.fn(),
      getModerationCases: jest.fn(),
      getModerationAppeals: jest.fn(),
      resolveModerationCase: jest.fn(),
      resolveModerationAppeal: jest.fn(),
      assignModerationCase: jest.fn(),
      getCaseReports: reads.getCaseReports,
      getReportsWithoutCase: reads.getReportsWithoutCase,
    },
    parkingApi: { getSpot: jest.fn(), getSpotMediaAccessUrl: jest.fn() },
    apiClient,
  };
});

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
    id: `0b8f6c3a-0000-4000-8000-${String(index).padStart(12, '0')}`,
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

function methodNotAllowed() {
  return new ParkioApiError(405, {
    code: 'METHOD_NOT_ALLOWED',
    message: 'Method Not Allowed',
    traceId: 'trace-old-server',
    timestamp: '2026-12-09T10:00:00Z',
  });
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

  // AY-9: a case was read as its reason alone; how urgent it is and who has it were left to the eye.
  it('says everything about a case in the list that its row shows', async () => {
    const openedAt = new Date(Date.now() - 3 * 3_600_000).toISOString();
    (moderationApi.getModerationCases as jest.Mock).mockResolvedValue([
      { ...userCase, openedAt },
      {
        ...userCase,
        id: '0b8f6c3a-0000-4000-8000-0000000000c2',
        targetType: 'PARKING_SPOT',
        reason: 'WRONG_LOCATION',
        severity: 'LOW',
        reportCount: 1,
        assignedModeratorId: '0b8f6c3a-0000-4000-8000-0000000000m1',
        openedAt,
      },
    ]);
    renderScreen(<ModerationQueueScreen />);

    const row = await screen.findByRole('button', { name: /^Spam/ });
    expect(row).toHaveAccessibleName('Spam, Yüksek, Kullanıcı, 2 rapor, 3 sa önce');
    expect(screen.getByRole('button', { name: /^Yanlış konum/ })).toHaveAccessibleName(
      'Yanlış konum, Düşük, Park yeri, 1 rapor, 3 sa önce, Üstlenildi',
    );
    fireEvent.press(row);
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(main)/moderation/[id]', params: { id: CASE_ID } });
  });

  it('lists the reports behind a case, with their text', async () => {
    get.mockResolvedValue({ data: [report(1), report(2, { reason: 'ABUSE_REPORT', description: null })] });
    renderScreen(<ModerationCaseScreen />);

    expect(await screen.findByText('Synthetic report text 1')).toBeTruthy();
    expect(screen.getByText('Hakaret veya kötüye kullanım')).toBeTruthy();
    expect(screen.getByText('Metin yok (veya bildirenin hesabı silindi).')).toBeTruthy();
    expect(get).toHaveBeenCalledWith(
      `/moderation/cases/${CASE_ID}/reports`,
      expect.objectContaining({ params: { page: 0, size: STAFF_REPORTS_PAGE_SIZE } }),
    );
  });

  it('pages the case reports while a page comes back full', async () => {
    const fullPage = Array.from({ length: STAFF_REPORTS_PAGE_SIZE }, (_, i) => report(i + 1));
    get.mockImplementation(async (_url: string, config: { params: { page: number } }) => ({
      data: config.params.page === 0 ? fullPage : [report(500, { description: 'Report on page two' })],
    }));
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByText('Daha fazla yükle'));

    expect(await screen.findByText('Report on page two')).toBeTruthy();
    expect(get).toHaveBeenLastCalledWith(
      `/moderation/cases/${CASE_ID}/reports`,
      expect.objectContaining({ params: { page: 1, size: STAFF_REPORTS_PAGE_SIZE } }),
    );
    // A short page is the last one.
    expect(screen.queryByText('Daha fazla yükle')).toBeNull();
  });

  it('shows a report once when a new one shifts it onto the next page', async () => {
    const fullPage = Array.from({ length: STAFF_REPORTS_PAGE_SIZE }, (_, i) => report(i + 1));
    const shifted = fullPage[fullPage.length - 1];
    get.mockImplementation(async (_url: string, config: { params: { page: number } }) => ({
      data: config.params.page === 0 ? fullPage : [shifted, report(500, { description: 'Report on page two' })],
    }));
    const errors = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByText('Daha fazla yükle'));

    expect(await screen.findByText('Report on page two')).toBeTruthy();
    expect(screen.getAllByText(shifted.description as string)).toHaveLength(1);
    expect(errors.mock.calls.flat().join(' ')).not.toMatch(/same key/);
    errors.mockRestore();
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
      data: [report(3, { caseId: null, targetType: 'PARKING_SPOT', reason: 'WRONG_LOCATION', reporterUserId: null, description: null })],
    });
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByText('Vakasız bildirimler'));

    expect(await screen.findByText('Yanlış konum')).toBeTruthy();
    expect(screen.getByText('Park yeri')).toBeTruthy();
    // Reporter and text left out by moderation: withheld, not "no text".
    expect(screen.getByText(/Bildiren ve metin gizli/)).toBeTruthy();
    expect(get).toHaveBeenCalledWith(
      '/moderation/reports',
      expect.objectContaining({ params: { withoutCase: true, page: 0, size: STAFF_REPORTS_PAGE_SIZE } }),
    );
    expect(screen.queryByText('Daha fazla yükle')).toBeNull();
  });

  // RVP-1: without its target nobody can follow such a report up.
  it('says what a report without a case is about, and opens the spot', async () => {
    const spotId = '0b8f6c3a-0000-4000-8000-0000000000d1';
    get.mockResolvedValue({
      data: [
        report(4, { caseId: null, targetType: 'PARKING_SPOT', targetId: spotId, reporterUserId: null }),
        report(5, { caseId: null, targetType: 'USER', targetId: '7c2e6c3a-0000-4000-8000-0000000000u9' }),
      ],
    });
    renderScreen(<ModerationQueueScreen />);
    fireEvent.press(await screen.findByText('Vakasız bildirimler'));

    fireEvent.press(await screen.findByLabelText('Park yerini görüntüle'));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(main)/spots/[id]', params: { id: spotId } });
    expect(screen.getByText('7c2e6c3a-0000-4000-8000-0000000000u9')).toBeTruthy();
    expect(screen.queryByText(spotId)).toBeNull();
  });

  it('says the list is not offered yet when the server maps the path for POST only (405)', async () => {
    get.mockRejectedValue(methodNotAllowed());
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByText('Vakasız bildirimler'));

    expect(await screen.findByText('Sunucu bu listeyi henüz sunmuyor.')).toBeTruthy();
    expect(screen.queryByText('Bildirimler yüklenemedi.')).toBeNull();
  });

  it('still shows a real outage on the list with a retry', async () => {
    get.mockRejectedValue(
      new ParkioApiError(503, {
        code: 'SERVICE_UNAVAILABLE',
        message: 'down',
        traceId: 'trace-down',
        timestamp: '2026-12-09T10:00:00Z',
      }),
    );
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByText('Vakasız bildirimler'));

    expect(await screen.findByText('Bildirimler yüklenemedi.')).toBeTruthy();
  });
});
