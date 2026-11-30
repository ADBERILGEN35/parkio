import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ParkioApiError } from '@parkio/api-client';
import { moderationActionsFor, type ModerationAppeal, type ModerationCase } from '@parkio/types';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import ModerationQueueScreen from '../../../../app/(main)/moderation/index';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { moderationApi } from '@/services/api';
import { useAuthStore } from '@/state/authStore';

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
}));

const getModerationCase = moderationApi.getModerationCase as jest.Mock;
const getModerationCases = moderationApi.getModerationCases as jest.Mock;
const getModerationAppeals = moderationApi.getModerationAppeals as jest.Mock;
const resolveModerationCase = moderationApi.resolveModerationCase as jest.Mock;
const resolveModerationAppeal = moderationApi.resolveModerationAppeal as jest.Mock;

function forbidden(message: string) {
  return new ParkioApiError(403, {
    code: 'FORBIDDEN',
    message,
    traceId: 'trace-forbidden',
    timestamp: '2026-06-11T10:00:00Z',
  });
}

const userCase: ModerationCase = {
  id: CASE_ID,
  targetType: 'USER',
  targetId: '0b8f6c3a-0000-4000-8000-0000000000u1',
  reason: 'SPAM_BEHAVIOR',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: '0b8f6c3a-0000-4000-8000-0000000000m1',
  reportCount: 2,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  resolvedAt: null,
};

const openAppeal: ModerationAppeal = {
  id: '0b8f6c3a-0000-4000-8000-0000000000a1',
  appealUserId: '0b8f6c3a-0000-4000-8000-0000000000u1',
  caseId: CASE_ID,
  note: 'Lütfen tekrar değerlendirin.',
  status: 'OPEN',
  resolverModeratorId: null,
  resolutionNote: null,
  createdAt: '2026-06-11T09:30:00Z',
  resolvedAt: null,
};

function signInAs(roles: string[]) {
  useAuthStore.getState().setSession({
    id: '0b8f6c3a-0000-4000-8000-0000000000m1',
    email: 'mod@parkio.test',
    roles,
    status: 'ACTIVE',
    emailVerified: true,
  } as never);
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

const CONTENT_ACTIONS = ['Sorun yok — kapat', 'Paylaşımı reddet', 'Riskli işaretle'];
const ACCOUNT_ACTIONS = [
  'Güven puanı düşür (−10)',
  'Puan düş (−25)',
  'Kullanıcıyı askıya al',
  'Hesabı geri aç',
];

/** #678: the resolve options follow moderation-service's rules for the caller's role. */
describe('moderation resolve actions by role', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    getModerationCase.mockResolvedValue(userCase);
  });

  afterEach(() => {
    act(() => useAuthStore.getState().clearSession());
  });

  it('never lists MARK_FILLED, and lists the account actions for admins only', () => {
    expect(moderationActionsFor(['MODERATOR'])).toEqual(['APPROVE', 'REJECT', 'MARK_RISKY']);
    expect(moderationActionsFor(['ADMIN'])).toEqual([
      'APPROVE',
      'REJECT',
      'MARK_RISKY',
      'REDUCE_TRUST',
      'DEDUCT_POINTS',
      'SUSPEND_USER',
      'RESTORE_USER',
    ]);
    expect(moderationActionsFor(['SUPER_ADMIN'])).not.toContain('MARK_FILLED');
    expect(moderationActionsFor(['SUPER_ADMIN'])).toEqual(moderationActionsFor(['ADMIN']));
  });

  it('still shows a closed case resolved with MARK_FILLED in its history', async () => {
    signInAs(['MODERATOR']);
    getModerationCase.mockResolvedValue({
      ...userCase,
      status: 'RESOLVED',
      resolutionAction: 'MARK_FILLED',
      resolvedAt: '2026-06-11T10:00:00Z',
    });
    renderScreen(<ModerationCaseScreen />);

    expect(await screen.findByText('Dolu işaretle')).toBeTruthy();
  });

  it('keeps the moderator copy for a refused content action', async () => {
    signInAs(['MODERATOR']);
    resolveModerationCase.mockRejectedValue(forbidden('Moderator or admin role required.'));
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));
    fireEvent.press(screen.getByLabelText('Sorun yok — kapat'));
    fireEvent.press(await screen.findByLabelText('Tamam'));

    expect(await screen.findByText('Moderatör veya yönetici yetkisi gerekir')).toBeTruthy();
    expect(screen.queryByText('Yönetici yetkisi gerekir')).toBeNull();
  });

  it('shows a refused appeal resolution as needing the admin role, in Turkish', async () => {
    signInAs(['ADMIN']);
    getModerationCases.mockResolvedValue([]);
    getModerationAppeals.mockResolvedValue([openAppeal]);
    resolveModerationAppeal.mockRejectedValue(forbidden('Admin role required.'));
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByLabelText('İtirazlar'));
    fireEvent.press(await screen.findByLabelText('Kabul et'));

    await waitFor(() => expect(resolveModerationAppeal).toHaveBeenCalled());
    expect(await screen.findByText('Yönetici yetkisi gerekir')).toBeTruthy();
    expect(screen.queryByText(/Admin role required/)).toBeNull();
  });

  it('offers a moderator the content actions only', async () => {
    signInAs(['MODERATOR']);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));

    for (const label of CONTENT_ACTIONS) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    for (const label of [...ACCOUNT_ACTIONS, 'Dolu işaretle']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('offers an admin the account actions too, never MARK_FILLED', async () => {
    signInAs(['ADMIN']);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));

    for (const label of [...CONTENT_ACTIONS, ...ACCOUNT_ACTIONS]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    expect(screen.queryByLabelText('Dolu işaretle')).toBeNull();
  });

  it('shows a refused admin action in Turkish, not the server message', async () => {
    signInAs(['ADMIN']);
    resolveModerationCase.mockRejectedValue(
      forbidden('Admin role required to suspend, restore, or apply trust/score penalties.'),
    );
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));
    fireEvent.press(screen.getByLabelText('Kullanıcıyı askıya al'));
    fireEvent.press(await screen.findByLabelText('Tamam'));

    await waitFor(() => expect(resolveModerationCase).toHaveBeenCalled());
    expect(await screen.findByText('Yönetici yetkisi gerekir')).toBeTruthy();
    expect(screen.queryByText(/Admin role required/)).toBeNull();
  });

  it('shows a moderator the appeal queue without resolve buttons', async () => {
    signInAs(['MODERATOR']);
    getModerationCases.mockResolvedValue([]);
    getModerationAppeals.mockResolvedValue([openAppeal]);
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByLabelText('İtirazlar'));

    expect(await screen.findByText('Lütfen tekrar değerlendirin.')).toBeTruthy();
    expect(screen.getByText('Yönetici yetkisi gerekir')).toBeTruthy();
    expect(screen.queryByLabelText('Kabul et')).toBeNull();
  });
});
