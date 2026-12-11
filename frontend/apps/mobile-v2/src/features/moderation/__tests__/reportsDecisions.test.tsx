import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ParkioApiError } from '@parkio/api-client';
import type { CaseAboutMe } from '@parkio/types';
import ReportsScreen from '../../../../app/(main)/reports';
import { en, tr } from '@/i18n/translations';
import { formatDateTime } from '@/lib/time';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { moderationApi } from '@/services/api';

const SPOT_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000f1';
const SPOT_ID = '0b8f6c3a-0000-4000-8000-0000000000s1';
const DEADLINE = '2026-12-31T10:00:00Z';

const mockParams: { caseId?: string } = {};
const mockPush = jest.fn();

jest.mock('expo-router', () => ({
  useLocalSearchParams: () => mockParams,
  useRouter: () => ({ push: mockPush, back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  moderationApi: {
    getMyReports: jest.fn(),
    getCasesAboutMe: jest.fn(),
    createAppeal: jest.fn(),
  },
}));

const getMyReports = moderationApi.getMyReports as jest.Mock;
const getCasesAboutMe = moderationApi.getCasesAboutMe as jest.Mock;
const createAppeal = moderationApi.createAppeal as jest.Mock;

const spotRejection: CaseAboutMe = {
  id: SPOT_CASE_ID,
  reason: 'FAKE_PHOTO',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-12-09T11:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: SPOT_ID,
  appealDeadline: DEADLINE,
};

function apiError(status: number, code: string) {
  return new ParkioApiError(status, { code, message: code, traceId: 'trace-test', timestamp: '2026-12-10T10:00:00Z' });
}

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

function openDecisions() {
  renderScreen(<ReportsScreen />);
  fireEvent.press(screen.getByLabelText(tr['reports.tab.penalties']));
}

/**
 * D-A3 (C2): the decisions about the user include the rejections of spots they shared, each with
 * its appeal deadline and the way to the spot; C17: ABUSE_REPORT reads as the misuse of the service
 * to the person it is about.
 */
describe('decisions about the user: spot decisions, deadlines and labels', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete mockParams.caseId;
    getMyReports.mockResolvedValue([]);
  });

  it('names a decision on a shared spot, says until when it can be appealed and links the spot', async () => {
    getCasesAboutMe.mockResolvedValue([spotRejection]);
    openDecisions();

    expect(await screen.findByText('Paylaştığınız bir park yeri reddedildi')).toBeTruthy();
    expect(screen.getByText(`Son itiraz tarihi: ${formatDateTime(DEADLINE, 'tr')}`)).toBeTruthy();
    expect(screen.queryByText(tr['reports.decision.REJECT'])).toBeNull();

    fireEvent.press(screen.getByRole('link', { name: tr['reports.viewSpot'] }));
    expect(mockPush).toHaveBeenCalledWith({ pathname: '/(main)/spots/[id]', params: { id: SPOT_ID } });
  });

  it('files the appeal of a spot decision', async () => {
    getCasesAboutMe.mockResolvedValue([spotRejection]);
    createAppeal.mockResolvedValue({ id: 'a1', caseId: SPOT_CASE_ID, status: 'OPEN' });
    openDecisions();

    fireEvent.press(await screen.findByRole('button', { name: tr['reports.appeal.cta'] }));
    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.submit'] }));

    await waitFor(() => expect(createAppeal).toHaveBeenCalledWith({ caseId: SPOT_CASE_ID }));
  });

  it('reads a stored "mark risky" on a spot as a decision on the spot', async () => {
    getCasesAboutMe.mockResolvedValue([{ ...spotRejection, resolutionAction: 'MARK_RISKY' }]);
    openDecisions();

    expect(await screen.findByText('Paylaştığınız bir park yeri riskli olarak işaretlendi')).toBeTruthy();
  });

  it('an item from an older server (no target type) is a decision about the account, as before', async () => {
    getCasesAboutMe.mockResolvedValue([
      {
        id: SPOT_CASE_ID,
        reason: 'SPAM_BEHAVIOR',
        resolutionAction: 'REJECT',
        resolvedAt: '2026-12-09T11:00:00Z',
        appealable: true,
        appealStatus: null,
      },
    ]);
    openDecisions();

    expect(await screen.findByText(tr['reports.decision.REJECT'])).toBeTruthy();
    expect(screen.queryByText(/Son itiraz tarihi/)).toBeNull();
    expect(screen.queryByRole('link', { name: tr['reports.viewSpot'] })).toBeNull();
  });

  it('says when the appeal period of a decision has ended', async () => {
    const ended = '2026-11-01T10:00:00Z';
    getCasesAboutMe.mockResolvedValue([{ ...spotRejection, appealable: false, appealDeadline: ended }]);
    openDecisions();

    expect(await screen.findByText(`İtiraz süresi doldu: ${formatDateTime(ended, 'tr')}`)).toBeTruthy();
    expect(screen.queryByRole('button', { name: tr['reports.appeal.cta'] })).toBeNull();
  });

  it('labels ABUSE_REPORT as misuse of the service, in both languages', async () => {
    expect(tr['reports.caseReason.ABUSE_REPORT']).toBe('Kurallara aykırı kullanım');
    expect(en['reports.caseReason.ABUSE_REPORT']).toBe('Misuse of the service');
    getCasesAboutMe.mockResolvedValue([
      { ...spotRejection, targetType: 'USER', spotId: null, reason: 'ABUSE_REPORT', resolutionAction: 'DEDUCT_POINTS' },
    ]);
    openDecisions();

    expect(await screen.findByText('Kurallara aykırı kullanım')).toBeTruthy();
    expect(screen.queryByText(tr['report.ABUSE_REPORT'])).toBeNull();
  });

  it('shows an action a newer server added as a decision, not as a key', async () => {
    getCasesAboutMe.mockResolvedValue([
      { ...spotRejection, targetType: 'USER', resolutionAction: 'WARN_USER' as CaseAboutMe['resolutionAction'] },
    ]);
    openDecisions();

    expect(await screen.findByText(tr['reports.decision.unknown'])).toBeTruthy();
    expect(screen.queryByText(/reports\.decision/)).toBeNull();
  });

  it('a decision whose appeal period ended meanwhile says so and reads the list again', async () => {
    getCasesAboutMe.mockResolvedValueOnce([spotRejection]).mockResolvedValue([
      { ...spotRejection, appealable: false, appealDeadline: '2026-12-01T10:00:00Z' },
    ]);
    createAppeal.mockRejectedValue(apiError(409, 'CASE_NOT_APPEALABLE'));
    openDecisions();

    fireEvent.press(await screen.findByRole('button', { name: tr['reports.appeal.cta'] }));
    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.submit'] }));

    expect(await screen.findByText(tr['reports.appeal.notAppealable'])).toBeTruthy();
    await waitFor(() => expect(getCasesAboutMe).toHaveBeenCalledTimes(2));
  });

  it('an empty list says that spot decisions appear here too', async () => {
    expect(tr['reports.penalties.empty']).toBe(
      'Hesabınız veya paylaştığınız park yerleri hakkında bir moderasyon kararı verilirse burada görünür ve ona buradan itiraz edebilirsiniz.',
    );
    expect(en['reports.penalties.empty']).toBe(
      'If a moderation decision is made about your account or a spot you shared, it appears here and you can appeal it from here.',
    );
    getCasesAboutMe.mockResolvedValue([]);
    openDecisions();

    expect(await screen.findByText(tr['reports.penalties.empty'])).toBeTruthy();
  });
});
