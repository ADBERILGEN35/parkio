import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { ParkioApiError } from '@parkio/api-client';
import { moderationActionsFor, type ModerationAppeal, type ModerationCase } from '@parkio/types';
import ModerationCaseScreen from '../../../../app/(main)/moderation/[id]';
import ModerationQueueScreen from '../../../../app/(main)/moderation/index';
import { IOS_SHEET_DISMISS_MS } from '@/components/ui/OptionSheet';
import { LocaleProvider } from '@/i18n/LocaleProvider';
import { ToastProvider } from '@/providers/ToastProvider';
import { ThemeProvider } from '@/theme/ThemeProvider';
import { moderationApi, parkingApi } from '@/services/api';
import { writeJson } from '@/services/jsonStore';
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
    // The case screen also lists the case's reports; these tests are about its decisions.
    getCaseReports: jest.fn(async () => []),
  },
  parkingApi: {
    getSpot: jest.fn(),
    getSpotMediaAccessUrl: jest.fn(),
  },
}));

const getModerationCase = moderationApi.getModerationCase as jest.Mock;
const getModerationCases = moderationApi.getModerationCases as jest.Mock;
const getModerationAppeals = moderationApi.getModerationAppeals as jest.Mock;
const resolveModerationCase = moderationApi.resolveModerationCase as jest.Mock;
const resolveModerationAppeal = moderationApi.resolveModerationAppeal as jest.Mock;
const getSpot = parkingApi.getSpot as jest.Mock;
const getSpotMediaAccessUrl = parkingApi.getSpotMediaAccessUrl as jest.Mock;

function apiError(status: number, code: string) {
  return new ParkioApiError(status, {
    code,
    message: 'refused',
    traceId: 'trace-refused',
    timestamp: '2026-06-11T10:00:00Z',
  });
}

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

const spotCase: ModerationCase = {
  ...userCase,
  targetType: 'PARKING_SPOT',
  targetId: '0b8f6c3a-0000-4000-8000-0000000000s1',
  reason: 'FAKE_PHOTO',
};

const photoCase: ModerationCase = {
  ...userCase,
  targetType: 'MEDIA',
  targetId: '0b8f6c3a-0000-4000-8000-0000000000p1',
  reason: 'FAKE_PHOTO',
};

const spot = {
  id: spotCase.targetId,
  addressText: 'Kordon Boyu 12',
  parkingContext: 'STREET',
  status: 'SUSPICIOUS',
  legalStatus: 'UNKNOWN',
  description: null,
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

/**
 * Chooses an action in the open action sheet. On iOS, the platform of these tests, the confirm
 * dialog opens once the sheet has faded out (MPROF-21).
 */
async function chooseAction(label: string) {
  fireEvent.press(screen.getByLabelText(label));
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, IOS_SHEET_DISMISS_MS));
  });
}

const CONTENT_ACTIONS = ['Sorun yok — kapat', 'Paylaşımı reddet'];
const ACCOUNT_ACTIONS = ['Güven puanı düşür', 'Puan düş', 'Kullanıcıyı askıya al', 'Hesabı geri aç'];

/** #678: the resolve options follow moderation-service's rules for the caller's role. */
describe('moderation resolve actions by role', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    await writeJson('locale', 'tr');
    getModerationCase.mockResolvedValue(userCase);
    getSpot.mockResolvedValue(spot);
    getSpotMediaAccessUrl.mockResolvedValue({ accessUrl: 'https://media.parkio.test/photo.jpg' });
  });

  afterEach(() => {
    act(() => useAuthStore.getState().clearSession());
  });

  it('never lists the retired MARK_FILLED or MARK_RISKY, and lists the account actions for admins only', () => {
    expect(moderationActionsFor(['MODERATOR'])).toEqual(['APPROVE', 'REJECT']);
    expect(moderationActionsFor(['ADMIN'])).toEqual([
      'APPROVE',
      'REJECT',
      'REDUCE_TRUST',
      'DEDUCT_POINTS',
      'SUSPEND_USER',
      'RESTORE_USER',
    ]);
    expect(moderationActionsFor(['SUPER_ADMIN'])).not.toContain('MARK_FILLED');
    expect(moderationActionsFor(['SUPER_ADMIN'])).not.toContain('MARK_RISKY');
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

    expect(await screen.findByText('Dolu işaretlendi')).toBeTruthy();
  });

  it('keeps the moderator copy for a refused content action', async () => {
    signInAs(['MODERATOR']);
    resolveModerationCase.mockRejectedValue(forbidden('Moderator or admin role required.'));
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));
    await chooseAction('Sorun yok — kapat');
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
    fireEvent.press(await screen.findByLabelText('İtirazı kabul et'));

    await waitFor(() => expect(resolveModerationAppeal).toHaveBeenCalled());
    expect(await screen.findByText('Yönetici yetkisi gerekir')).toBeTruthy();
    expect(screen.queryByText(/Admin role required/)).toBeNull();
    expect(screen.queryByText('İtiraz kabul edilsin mi?')).toBeNull();
  });

  // MB-23: one press on the list decided an appeal, and nothing takes a decision back.
  it.each([
    ['Kabul et', 'İtiraz kabul edilsin mi?', 'İtirazı kabul et', true],
    ['Reddet', 'İtiraz reddedilsin mi?', 'İtirazı reddet', false],
  ])('asks before an appeal is decided: "%s"', async (button, question, confirm, accepted) => {
    signInAs(['ADMIN']);
    getModerationCases.mockResolvedValue([]);
    getModerationAppeals.mockResolvedValue([openAppeal]);
    resolveModerationAppeal.mockResolvedValue({ ...openAppeal, status: accepted ? 'ACCEPTED' : 'REJECTED' });
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByLabelText('İtirazlar'));
    fireEvent.press(await screen.findByLabelText(button));
    expect(await screen.findByText(question)).toBeTruthy();
    expect(resolveModerationAppeal).not.toHaveBeenCalled();
    fireEvent.press(screen.getByLabelText('Vazgeç'));
    expect(screen.queryByText(question)).toBeNull();
    expect(resolveModerationAppeal).not.toHaveBeenCalled();

    fireEvent.press(screen.getByLabelText(button));
    fireEvent.press(await screen.findByLabelText(confirm));
    await waitFor(() => expect(resolveModerationAppeal).toHaveBeenCalledWith(openAppeal.id, { accepted }));
    expect(resolveModerationAppeal).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByText(question)).not.toBeOnTheScreen());
  });

  it('sends one decision for two presses in the same moment', async () => {
    signInAs(['ADMIN']);
    getModerationCases.mockResolvedValue([]);
    getModerationAppeals.mockResolvedValue([openAppeal]);
    resolveModerationAppeal.mockResolvedValue({ ...openAppeal, status: 'ACCEPTED' });
    renderScreen(<ModerationQueueScreen />);

    fireEvent.press(await screen.findByLabelText('İtirazlar'));
    fireEvent.press(await screen.findByLabelText('Kabul et'));
    const confirm = await screen.findByLabelText('İtirazı kabul et');
    act(() => {
      fireEvent.press(confirm);
      fireEvent.press(confirm);
    });

    await waitFor(() => expect(screen.queryByText('İtiraz kabul edilsin mi?')).not.toBeOnTheScreen());
    expect(resolveModerationAppeal).toHaveBeenCalledTimes(1);
  });

  it('offers a moderator the content actions only', async () => {
    signInAs(['MODERATOR']);
    getModerationCase.mockResolvedValue(spotCase);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));

    for (const label of CONTENT_ACTIONS) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    for (const label of [...ACCOUNT_ACTIONS, 'Riskli işaretle', 'Dolu işaretle']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('offers an admin the account actions on an account case, never a spot decision or MARK_FILLED', async () => {
    signInAs(['ADMIN']);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));

    for (const label of ['Sorun yok — kapat', ...ACCOUNT_ACTIONS]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    for (const label of ['Paylaşımı reddet', 'Riskli işaretle', 'Dolu işaretle']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('offers no account action on a spot case, even to an admin', async () => {
    signInAs(['ADMIN']);
    getModerationCase.mockResolvedValue(spotCase);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));

    for (const label of CONTENT_ACTIONS) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    for (const label of ACCOUNT_ACTIONS) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('offers only the dismissal on a photo case', async () => {
    signInAs(['ADMIN']);
    getModerationCase.mockResolvedValue(photoCase);
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));

    expect(screen.getByLabelText('Sorun yok — kapat')).toBeTruthy();
    for (const label of [...ACCOUNT_ACTIONS, 'Paylaşımı reddet', 'Riskli işaretle']) {
      expect(screen.queryByLabelText(label)).toBeNull();
    }
  });

  it('says why a decision about the caller\'s own account is refused', async () => {
    signInAs(['ADMIN']);
    resolveModerationCase.mockRejectedValue(apiError(403, 'OWN_CASE_DECISION'));
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));
    await chooseAction('Kullanıcıyı askıya al');
    fireEvent.press(await screen.findByLabelText('Tamam'));

    expect(
      await screen.findByText('Kendi hesabınızla ilgili bir vakada veya itirazda karar veremezsiniz.'),
    ).toBeTruthy();
    expect(screen.queryByText('Yönetici yetkisi gerekir')).toBeNull();
  });

  it('reloads a case whose decision was refused, so a case closed meanwhile shows as closed', async () => {
    signInAs(['MODERATOR']);
    resolveModerationCase.mockRejectedValue(apiError(409, 'INVALID_CASE_STATE'));
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));
    getModerationCase.mockResolvedValue({
      ...userCase,
      status: 'RESOLVED',
      resolutionAction: 'APPROVE',
      resolvedAt: '2026-06-11T10:00:00Z',
    });
    await chooseAction('Sorun yok — kapat');
    fireEvent.press(await screen.findByLabelText('Tamam'));

    expect(await screen.findByText('Sorun yok — kapatıldı')).toBeTruthy();
    expect(screen.queryByLabelText('İç not (isteğe bağlı)')).toBeNull();
  });

  it('limits the decision note to what the server accepts, with a visible counter', async () => {
    signInAs(['MODERATOR']);
    renderScreen(<ModerationCaseScreen />);

    const field = await screen.findByLabelText('İç not (isteğe bağlı)');
    expect(field.props.maxLength).toBe(1000);
    fireEvent.changeText(field, 'Konum yanlış.');
    expect(screen.getByText('13 / 1000')).toBeTruthy();
  });

  // The person concerned never sees the note: staff wrote an explanation into it that nobody got.
  it.each([
    ['tr', 'İç not (isteğe bağlı)', 'Yalnızca ekip okur', 'ilgili kişi bu notu değil, kararı ve gerekçesini görür.'],
    ['en', 'Internal note (optional)', 'Only staff can read it', 'the person concerned sees the decision and its reason, not this note.'],
  ])('says who reads the decision note (%s)', async (locale, label, placeholder, who) => {
    await writeJson('locale', locale);
    signInAs(['MODERATOR']);
    renderScreen(<ModerationCaseScreen />);

    expect((await screen.findByLabelText(label)).props.placeholder).toBe(placeholder);
    expect(screen.getByText(who, { exact: false })).toBeOnTheScreen();
  });

  // MB-23: the box cut an upright photo to less than half, and the photo cannot be opened.
  it('shows the whole evidence photo', async () => {
    signInAs(['MODERATOR']);
    getModerationCase.mockResolvedValue(spotCase);
    renderScreen(<ModerationCaseScreen />);

    const photo = await screen.findByTestId('case-evidence-photo');
    expect(photo.props.resizeMode).toBe('contain');
    const { height } = StyleSheet.flatten(screen.getByTestId('case-evidence-frame').props.style);
    expect(height).toBeGreaterThanOrEqual(320);
  });

  it('says the evidence photo could not be loaded and loads it again on retry', async () => {
    signInAs(['MODERATOR']);
    getModerationCase.mockResolvedValue(spotCase);
    getSpotMediaAccessUrl.mockRejectedValueOnce(apiError(503, 'SERVICE_UNAVAILABLE'));
    renderScreen(<ModerationCaseScreen />);

    expect(await screen.findByText('Fotoğraf yüklenemedi.')).toBeTruthy();
    expect(screen.getByText('Kordon Boyu 12')).toBeTruthy();

    fireEvent.press(screen.getByLabelText('Tekrar dene'));

    await waitFor(() => expect(screen.queryByText('Fotoğraf yüklenemedi.')).not.toBeOnTheScreen());
    expect(getSpotMediaAccessUrl).toHaveBeenCalledTimes(2);
  });

  it('says a refused photo is not available and offers no retry that cannot succeed', async () => {
    signInAs(['MODERATOR']);
    getModerationCase.mockResolvedValue(spotCase);
    getSpotMediaAccessUrl.mockRejectedValue(apiError(404, 'SPOT_NOT_FOUND'));
    renderScreen(<ModerationCaseScreen />);

    expect(await screen.findByText('Bu yerin fotoğrafına ulaşılamıyor.')).toBeTruthy();
    expect(screen.queryByLabelText('Tekrar dene')).toBeNull();
  });

  describe('approving a spot waiting for review, which publishes it', () => {
    const NEEDS_PHOTO = 'Onay yeri yayınlar: önce fotoğrafın yüklenmesi gerekir.';

    beforeEach(() => {
      signInAs(['MODERATOR']);
      getModerationCase.mockResolvedValue(spotCase);
      getSpot.mockResolvedValue({ ...spot, status: 'PENDING_REVIEW' });
    });

    it('waits until the photo has loaded', async () => {
      renderScreen(<ModerationCaseScreen />);
      const image = await screen.findByTestId('case-evidence-photo');

      fireEvent.press(screen.getByLabelText('Karar'));
      expect(screen.getByLabelText('Sorun yok — kapat').props.accessibilityState.disabled).toBe(true);
      expect(screen.getByText(NEEDS_PHOTO)).toBeTruthy();

      fireEvent(image, 'load');
      expect(screen.getByLabelText('Sorun yok — kapat').props.accessibilityState.disabled).toBe(false);
      expect(screen.queryByText(NEEDS_PHOTO)).toBeNull();
    });

    it('is not possible when the photo failed, while a rejection still is', async () => {
      getSpotMediaAccessUrl.mockRejectedValue(apiError(503, 'SERVICE_UNAVAILABLE'));
      renderScreen(<ModerationCaseScreen />);
      expect(await screen.findByText('Fotoğraf yüklenemedi.')).toBeTruthy();

      fireEvent.press(screen.getByLabelText('Karar'));
      expect(screen.getByLabelText('Sorun yok — kapat').props.accessibilityState.disabled).toBe(true);
      expect(screen.getByLabelText('Paylaşımı reddet').props.accessibilityState.disabled).toBe(false);
    });

    it('does not apply to a spot that is not waiting for review', async () => {
      getSpot.mockResolvedValue(spot);
      getSpotMediaAccessUrl.mockRejectedValue(apiError(503, 'SERVICE_UNAVAILABLE'));
      renderScreen(<ModerationCaseScreen />);
      expect(await screen.findByText('Fotoğraf yüklenemedi.')).toBeTruthy();

      fireEvent.press(screen.getByLabelText('Karar'));
      expect(screen.getByLabelText('Sorun yok — kapat').props.accessibilityState.disabled).toBe(false);
    });
  });

  it('shows a refused admin action in Turkish, not the server message', async () => {
    signInAs(['ADMIN']);
    resolveModerationCase.mockRejectedValue(
      forbidden('Admin role required to suspend, restore, or apply trust/score penalties.'),
    );
    renderScreen(<ModerationCaseScreen />);

    fireEvent.press(await screen.findByLabelText('Karar'));
    await chooseAction('Kullanıcıyı askıya al');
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
