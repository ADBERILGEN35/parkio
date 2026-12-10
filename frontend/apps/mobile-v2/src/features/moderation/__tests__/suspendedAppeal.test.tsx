import { Linking } from 'react-native';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { apiErrorMessages, type CaseAboutMe } from '@parkio/types';
import { forgetAuthEmail, rememberAuthEmail } from '@/features/auth/knownEmail';
import { en, tr } from '@/i18n/translations';
import { formatDateTime } from '@/lib/time';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '@/services/secureStore';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayRequest,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import SuspendedScreen from '../../../../app/(main)/suspended';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockReplace = jest.fn();
const mockSignOut = jest.fn();
const mockUnregisterPushToken = jest.fn();

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/auth', () => ({
  signOut: (...args: unknown[]) => mockSignOut(...args),
}));

jest.mock('@/services/pushNotifications', () => ({
  unregisterPushToken: (...args: unknown[]) => mockUnregisterPushToken(...args),
}));

class MemoryBackend implements SecureStoreBackend {
  map = new Map<string, string>();
  async getItemAsync(key: string) {
    return this.map.get(key) ?? null;
  }
  async setItemAsync(key: string, value: string) {
    this.map.set(key, value);
  }
  async deleteItemAsync(key: string) {
    this.map.delete(key);
  }
}

const EMAIL = 'driver@example.com';
const PASSWORD = 'Testtest-testtest-1A';
const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000e1';
const DEADLINE = '2026-12-31T10:00:00Z';

const suspension: CaseAboutMe = {
  id: CASE_ID,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'SUSPEND_USER',
  resolvedAt: '2026-12-01T10:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'USER',
  spotId: null,
  appealDeadline: DEADLINE,
};

const appealSession = {
  accessToken: 'appeal-a',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  refreshTokenExpiresAt: null,
  refreshToken: null,
  user: { id: 'user-s', email: EMAIL, roles: ['USER'], status: 'SUSPENDED', emailVerified: true },
};

function filedAppeal(note: string | null) {
  return {
    id: '0b8f6c3a-0000-4000-8000-0000000000a9',
    appealUserId: 'user-s',
    caseId: CASE_ID,
    note,
    status: 'OPEN',
    resolverModeratorId: null,
    resolutionNote: null,
    createdAt: '2026-12-02T10:00:00Z',
    resolvedAt: null,
  };
}

/**
 * A suspended account reads the decision about it and appeals it (D-A1, C1): the password opens a
 * short appeal session whose token reads the decisions and files the appeal, and nothing else. The
 * token is never stored, and the app's own (suspended) session is never used for these calls.
 */
describe('suspended screen: decision and appeal', () => {
  let uninstall: () => void = () => undefined;

  function gateway(routes: Record<string, GatewayRoute>): GatewayRequest[] {
    const installed = installFakeGateway(routes);
    uninstall = installed.uninstall;
    return installed.seen;
  }

  function openSession() {
    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), PASSWORD);
    fireEvent.press(screen.getByRole('button', { name: tr['auth.suspended.appeal.open'] }));
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    mockSignOut.mockResolvedValue({ allDevicesRevoked: false });
    mockUnregisterPushToken.mockResolvedValue(undefined);
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    // The session the account had when it was suspended: the appeal never sends or replaces it.
    await tokenStorage.persistSession({
      accessToken: 'access-old',
      refreshToken: 'refresh-old',
      userId: 'user-s',
    });
    useAuthStore.setState({ status: 'suspended', user: null });
    rememberAuthEmail(EMAIL);
  });

  afterEach(() => {
    uninstall();
    forgetAuthEmail();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('says what happened in both languages and how to reach support', () => {
    expect(tr['auth.suspended.body']).toBe('Hesabınız askıya alındığı için Parkio şu anda kullanılamıyor.');
    expect(en['auth.suspended.body']).toBe('Your account has been suspended, so Parkio is unavailable right now.');
    expect(tr['auth.suspended.contact']).toBe(
      'Uygulama içinden itiraz edemezseniz hesabınıza kayıtlı e-posta adresinden şu adrese yazın:',
    );
    expect(en['auth.suspended.contact']).toBe('If you cannot appeal in the app, write from your account email to:');
  });

  it('opens the appeal with the password, lists the decision and files the appeal with the appeal token only', async () => {
    let appealed = false;
    const seen = gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({
        status: 200,
        data: [appealed ? { ...suspension, appealable: false, appealStatus: 'OPEN' } : suspension],
      }),
      'POST /moderation/appeals': (request) => {
        appealed = true;
        return { status: 201, data: filedAppeal((request.body as { note?: string }).note ?? null) };
      },
    });
    renderWithProviders(<SuspendedScreen />);

    expect(screen.getByText(tr['auth.suspended.body'])).toBeTruthy();
    expect(screen.getByText(tr['auth.suspended.appeal.prompt'])).toBeTruthy();
    // The address the account signed in with is filled in: only the password is asked.
    expect(screen.getByLabelText(tr['auth.email']).props.value).toBe(EMAIL);
    openSession();

    expect(await screen.findByText(tr['reports.caseReason.ABUSE_REPORT'])).toBeTruthy();
    expect(screen.getByText(`Son itiraz tarihi: ${formatDateTime(DEADLINE, 'tr')}`)).toBeTruthy();
    expect(seen[0]).toEqual({
      call: 'POST /auth/appeal-session',
      authorization: null,
      body: { email: EMAIL, password: PASSWORD },
    });
    expect(seen[1]).toMatchObject({ call: 'GET /moderation/cases/me', authorization: 'Bearer appeal-a' });

    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.cta'] }));
    expect(screen.getByTestId('appeal-case-id')).toHaveTextContent(CASE_ID);
    fireEvent.changeText(screen.getByPlaceholderText(tr['reports.appeal.placeholder']), 'Kimseye hakaret etmedim.');
    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.submit'] }));

    expect(await screen.findByText(tr['reports.appeal.OPEN'])).toBeTruthy();
    expect(screen.getByText(tr['reports.appeal.submitted'])).toBeTruthy();
    expect(seen.find((request) => request.call === 'POST /moderation/appeals')).toEqual({
      call: 'POST /moderation/appeals',
      authorization: 'Bearer appeal-a',
      body: { caseId: CASE_ID, note: 'Kimseye hakaret etmedim.' },
    });
    // The appeal token never became the app's session.
    expect(tokenStorage.getAccessToken()).toBe('access-old');
    expect(useAuthStore.getState().status).toBe('suspended');
    expect(seen.every((request) => request.authorization !== 'Bearer access-old')).toBe(true);
  });

  it('says so on a wrong password, with the sign-in text', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 401, data: gatewayErrorBody('INVALID_CREDENTIALS') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['apiError.INVALID_CREDENTIALS'])).toBeTruthy();
    expect(screen.queryByText(tr['auth.suspended.appeal.unavailable'])).toBeNull();
  });

  it('an older gateway without the appeal reads "try again later", never "wrong password"', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 401, data: gatewayErrorBody('MISSING_TOKEN') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['auth.suspended.appeal.unavailable'])).toBeTruthy();
    expect(screen.queryByText(tr['apiError.INVALID_CREDENTIALS'])).toBeNull();
  });

  it('an account that cannot appeal in the app (banned) is pointed to the address', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 403, data: gatewayErrorBody('USER_NOT_ACTIVE') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['auth.suspended.appeal.notAppealable'])).toBeTruthy();
    // The 403 belongs to the appeal call: it does not touch the app's session.
    expect(useAuthStore.getState().status).toBe('suspended');
  });

  it('a session answer without a token reads "try again later"', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: { ...appealSession, accessToken: null } }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['auth.suspended.appeal.unavailable'])).toBeTruthy();
  });

  it('an account that is active again signs in: push released, local sign-out, then sign-in', async () => {
    const seen = gateway({
      'POST /auth/appeal-session': () => ({ status: 409, data: gatewayErrorBody('ACCOUNT_NOT_SUSPENDED') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    // The shared catalogue's text for the code (AUTH-B1, #988), not a text of the appeal flow's own.
    expect(await screen.findByText(apiErrorMessages('tr').ACCOUNT_NOT_SUSPENDED)).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: tr['auth.login.cta'] }));

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/login'));
    expect(mockUnregisterPushToken).toHaveBeenCalledTimes(1);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
    expect(mockUnregisterPushToken.mock.invocationCallOrder[0]).toBeLessThan(
      mockSignOut.mock.invocationCallOrder[0],
    );
    expect(seen).toHaveLength(1);
  });

  it('a decision read refused because the status changed ends the session and asks to sign in', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 401, data: gatewayErrorBody('TOKEN_REVOKED') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['auth.suspended.appeal.statusChanged'])).toBeTruthy();
    expect(screen.getByRole('button', { name: tr['auth.login.cta'] })).toBeTruthy();
    expect(useAuthStore.getState().status).toBe('suspended');
  });

  it('a token refused at its first use (appeal turned off on the gateway) reads "try again later"', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 401, data: gatewayErrorBody('INVALID_TOKEN') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['auth.suspended.appeal.unavailable'])).toBeTruthy();
    expect(screen.queryByText(tr['auth.suspended.appeal.ended'])).toBeNull();
  });

  it('an expired session asks for the password again, keeping the address, the decision and the note', async () => {
    let appealAttempts = 0;
    const seen = gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 200, data: [suspension] }),
      'POST /moderation/appeals': () => {
        appealAttempts += 1;
        return appealAttempts === 1
          ? { status: 401, data: gatewayErrorBody('INVALID_TOKEN') }
          : { status: 201, data: filedAppeal('Hata var.') };
      },
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();
    fireEvent.press(await screen.findByRole('button', { name: tr['reports.appeal.cta'] }));
    fireEvent.changeText(screen.getByPlaceholderText(tr['reports.appeal.placeholder']), 'Hata var.');
    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.submit'] }));

    expect(await screen.findByText(tr['auth.suspended.appeal.ended'])).toBeTruthy();
    expect(screen.getByLabelText(tr['auth.email']).props.value).toBe(EMAIL);
    expect(screen.getByLabelText(tr['auth.password']).props.value).toBe('');

    openSession();
    // The decision being appealed opens again with its note.
    expect(await screen.findByDisplayValue('Hata var.')).toBeTruthy();
    expect(screen.getByTestId('appeal-case-id')).toHaveTextContent(CASE_ID);
    expect(seen.filter((request) => request.call === 'POST /auth/appeal-session')).toHaveLength(2);
  });

  it('a decision that cannot be appealed any more says why and reads the list again', async () => {
    let reads = 0;
    const seen = gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => {
        reads += 1;
        return {
          status: 200,
          data: [
            reads === 1
              ? suspension
              : { ...suspension, appealable: false, appealDeadline: '2026-12-02T10:00:00Z' },
          ],
        };
      },
      'POST /moderation/appeals': () => ({ status: 409, data: gatewayErrorBody('CASE_NOT_APPEALABLE') }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();
    fireEvent.press(await screen.findByRole('button', { name: tr['reports.appeal.cta'] }));
    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.submit'] }));

    expect(await screen.findByText(tr['reports.appeal.notAppealable'])).toBeTruthy();
    await waitFor(() =>
      expect(seen.filter((request) => request.call === 'GET /moderation/cases/me')).toHaveLength(2),
    );
  });

  it('a read that fails keeps the session and offers a retry', async () => {
    let reads = 0;
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => {
        reads += 1;
        return reads === 1
          ? { status: 503, data: gatewayErrorBody('USER_STATUS_UNAVAILABLE') }
          : { status: 200, data: [suspension] };
      },
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['apiError.USER_STATUS_UNAVAILABLE'])).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: tr['common.retry'] }));
    expect(await screen.findByText(tr['reports.caseReason.ABUSE_REPORT'])).toBeTruthy();
  });

  it('no decision to show points to the address', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 200, data: [] }),
    });
    renderWithProviders(<SuspendedScreen />);

    openSession();

    expect(await screen.findByText(tr['auth.suspended.appeal.empty'])).toBeTruthy();
  });

  it('the support address opens the mail app', () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    renderWithProviders(<SuspendedScreen />);

    fireEvent.press(screen.getByRole('link', { name: 'info@parkio.dev' }));

    expect(openURL).toHaveBeenCalledWith('mailto:info@parkio.dev');
    openURL.mockRestore();
  });
});
