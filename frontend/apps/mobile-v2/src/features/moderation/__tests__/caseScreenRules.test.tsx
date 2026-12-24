import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ParkioApiError } from '@parkio/api-client';
import type { ModerationCase } from '@parkio/types';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import { IOS_SHEET_DISMISS_MS } from '@/components/ui/OptionSheet';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { en, tr } from '@/i18n/translations';
import { formatDateTime } from '@/lib/time';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { moderationApi, parkingApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';

const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c2';

jest.mock('expo-router', () => ({
  Redirect: () => null,
  useLocalSearchParams: () => ({ id: '0b8f6c3a-0000-4000-8000-0000000000c2' }),
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true, replace: jest.fn() }),
}));

jest.mock('@/services/api', () => ({
  moderationApi: {
    getModerationCase: jest.fn(),
    resolveModerationCase: jest.fn(),
    assignModerationCase: jest.fn(),
    getCaseReports: jest.fn(async () => []),
  },
  parkingApi: {
    getSpot: jest.fn(),
    getSpotMediaAccessUrl: jest.fn(),
  },
}));

const getModerationCase = moderationApi.getModerationCase as jest.Mock;
const assignModerationCase = moderationApi.assignModerationCase as jest.Mock;
const resolveModerationCase = moderationApi.resolveModerationCase as jest.Mock;
const getSpot = parkingApi.getSpot as jest.Mock;

const SPOT_ENDED_AT = '2026-06-11T09:20:00Z';

const openCase: ModerationCase = {
  id: CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: '0b8f6c3a-0000-4000-8000-0000000000s2',
  reason: 'FAKE_PHOTO',
  severity: 'MEDIUM',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 1,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  resolvedAt: null,
};

function signInAsModerator() {
  useAuthStore.getState().setSession({
    id: '0b8f6c3a-0000-4000-8000-0000000000m2',
    email: 'mod@parkio.test',
    roles: ['MODERATOR'],
    status: 'ACTIVE',
    emailVerified: true,
  } as never);
}

function renderCase() {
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
            <QueryClientProvider client={client}>
              <ModerationCaseScreen />
            </QueryClientProvider>
          </ToastProvider>
        </LocaleProvider>
      </ThemeProvider>
    </SafeAreaProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  signInAsModerator();
  getModerationCase.mockResolvedValue(openCase);
  getSpot.mockResolvedValue({
    id: openCase.targetId,
    addressText: 'Kordon Boyu 12',
    parkingContext: 'STREET',
    status: 'ACTIVE',
    legalStatus: 'UNKNOWN',
    description: null,
  });
  (parkingApi.getSpotMediaAccessUrl as jest.Mock).mockResolvedValue({ accessUrl: 'https://media.parkio.test/p.jpg' });
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  act(() => useAuthStore.getState().clearSession());
});

/**
 * MPROF-21: iOS presents one modal at a time and may refuse a second one while the first is still
 * being dismissed, so the confirm dialog opens only once the action sheet has gone.
 */
describe('action sheet to confirm dialog', () => {
  it('on iOS opens the confirm dialog only after the action sheet has faded out', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    renderCase();

    fireEvent.press(await screen.findByLabelText('Karar'));
    jest.useFakeTimers();
    fireEvent.press(screen.getByLabelText('Sorun yok — kapat'));

    act(() => jest.advanceTimersByTime(IOS_SHEET_DISMISS_MS - 1));
    expect(screen.queryByLabelText('Tamam')).toBeNull();
    act(() => jest.advanceTimersByTime(1));
    expect(screen.getByLabelText('Tamam')).toBeTruthy();
    jest.useRealTimers();

    resolveModerationCase.mockResolvedValue({ ...openCase, status: 'RESOLVED', resolutionAction: 'APPROVE' });
    fireEvent.press(screen.getByLabelText('Tamam'));
    await waitFor(() => expect(resolveModerationCase).toHaveBeenCalledWith(CASE_ID, { action: 'APPROVE' }));
  });

  it('on Android opens it as soon as the sheet closes', async () => {
    jest.replaceProperty(Platform, 'OS', 'android');
    renderCase();

    fireEvent.press(await screen.findByLabelText('Karar'));
    fireEvent.press(screen.getByLabelText('Sorun yok — kapat'));

    expect(screen.getByLabelText('Tamam')).toBeTruthy();
  });

  it('opens nothing when the sheet is closed without a choice', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    renderCase();

    fireEvent.press(await screen.findByLabelText('Karar'));
    jest.useFakeTimers();
    fireEvent.press(screen.getByTestId('sheet-backdrop'));
    act(() => jest.advanceTimersByTime(IOS_SHEET_DISMISS_MS));

    expect(screen.queryByLabelText('Tamam')).toBeNull();
  });
});

/** D-B7 (MOD-10): mobile assigns only unassigned cases and says so when it loses a race. */
describe('assignment race', () => {
  it('says the case is assigned to another moderator and shows it as assigned', async () => {
    assignModerationCase.mockRejectedValue(
      new ParkioApiError(409, {
        code: 'CASE_ASSIGNED',
        message: 'assigned',
        traceId: 'trace-assigned',
        timestamp: '2026-06-11T10:00:00Z',
      }),
    );
    renderCase();

    fireEvent.press(await screen.findByLabelText('Üstlen'));
    getModerationCase.mockResolvedValue({ ...openCase, assignedModeratorId: '0b8f6c3a-0000-4000-8000-0000000000m9' });

    expect(await screen.findByText('Bu vaka başka bir moderatöre atanmış.')).toBeTruthy();
    expect(await screen.findByText(/Üstlenildi/)).toBeTruthy();
    expect(screen.queryByLabelText('Üstlen')).toBeNull();
    expect(getModerationCase).toHaveBeenCalledTimes(2);
  });
});

/** D-B6 (MOD-14): a case about a published spot that has ended stays open and says so. */
describe('a spot that has ended', () => {
  it('shows when and how the spot ended, and that a decision still counts', async () => {
    getModerationCase.mockResolvedValue({ ...openCase, spotEndedAt: SPOT_ENDED_AT, spotEndReason: 'EXPIRED' });
    renderCase();

    expect(await screen.findByText(tr['mod.case.spotEnded'])).toBeTruthy();
    expect(
      screen.getByText(`Park yeri sona erdi · ${formatDateTime(SPOT_ENDED_AT, 'tr')} (süresi doldu).`),
    ).toBeTruthy();
    expect(screen.getByText(tr['mod.case.spotEndedDecision'])).toBeTruthy();
    // Still decidable.
    expect(screen.getByLabelText('Karar')).toBeTruthy();
  });

  // PG-2: the case stays open after the owner took the spot back.
  it('says that the owner withdrew the spot', async () => {
    getModerationCase.mockResolvedValue({
      ...openCase,
      spotEndedAt: SPOT_ENDED_AT,
      spotEndReason: 'WITHDRAWN_BY_OWNER',
    });
    renderCase();

    expect(
      await screen.findByText(
        `Park yeri sona erdi · ${formatDateTime(SPOT_ENDED_AT, 'tr')} (sahibi geri çekti).`,
      ),
    ).toBeTruthy();
    expect(en['mod.spotEndReason.WITHDRAWN_BY_OWNER']).toBe('its owner withdrew it');
  });

  it('names a reason this build does not know only as an ended spot', async () => {
    getModerationCase.mockResolvedValue({
      ...openCase,
      spotEndedAt: SPOT_ENDED_AT,
      spotEndReason: 'A_REASON_ADDED_LATER',
    });
    renderCase();

    expect(await screen.findByText(`Park yeri sona erdi · ${formatDateTime(SPOT_ENDED_AT, 'tr')}.`)).toBeTruthy();
    expect(screen.queryByText(/A_REASON_ADDED_LATER/)).toBeNull();
  });

  it('says nothing for a case from an older server or a closed case', async () => {
    renderCase();
    expect(await screen.findByLabelText('Karar')).toBeTruthy();
    expect(screen.queryByText(tr['mod.case.spotEnded'])).toBeNull();

    getModerationCase.mockResolvedValue({
      ...openCase,
      status: 'RESOLVED',
      resolutionAction: 'APPROVE',
      resolvedAt: '2026-06-11T10:00:00Z',
      spotEndedAt: SPOT_ENDED_AT,
      spotEndReason: 'CLAIMED',
    });
    screen.unmount();
    renderCase();
    expect(await screen.findByText('Sorun yok — kapatıldı')).toBeTruthy();
    expect(screen.queryByText(tr['mod.case.spotEnded'])).toBeNull();
  });

  it('reads in English', () => {
    expect(en['mod.case.spotEndedAt']).toBe('The spot ended · {when} ({reason}).');
    expect(en['mod.spotEndReason.CLAIMED']).toBe('it was taken');
  });
});

/** MC-10: approving can publish the spot, so nobody approves what they could not see. */
describe('approving a spot that is not loaded', () => {
  const apiError = (status: number, code: string) =>
    new ParkioApiError(status, { code, message: code, traceId: 'trace-1', timestamp: '2026-12-23T00:00:00Z' });
  const approve = () => screen.getByLabelText('Sorun yok — kapat');

  it('is refused after a failed request, which can be tried again', async () => {
    getSpot.mockRejectedValueOnce(apiError(500, 'INTERNAL_ERROR'));
    renderCase();
    const retry = await screen.findByRole('button', { name: tr['common.retry'] });
    expect(screen.queryByText(tr['spot.notFound'])).toBeNull();
    expect(screen.getByText(tr['spot.loadError'])).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Karar'));
    expect(approve()).toBeDisabled();
    fireEvent.press(approve());
    expect(screen.queryByLabelText('Tamam')).toBeNull();

    fireEvent.press(retry);
    expect(await screen.findByText('Kordon Boyu 12')).toBeTruthy();
    expect(approve()).toBeEnabled();
  });

  it('is refused while the request runs', async () => {
    getSpot.mockReturnValue(new Promise(() => undefined));
    renderCase();
    fireEvent.press(await screen.findByLabelText('Karar'));
    expect(approve()).toBeDisabled();
  });

  it('stays possible for a spot that is gone: nothing is published', async () => {
    getSpot.mockRejectedValue(apiError(404, 'SPOT_NOT_FOUND'));
    renderCase();
    expect(await screen.findByText(tr['spot.notFound'])).toBeTruthy();
    fireEvent.press(screen.getByLabelText('Karar'));
    expect(approve()).toBeEnabled();
  });
});
