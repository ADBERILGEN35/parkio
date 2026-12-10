import { useEffect } from 'react';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import type { QueryClient } from '@tanstack/react-query';
import { NetworkError } from '@parkio/api-client';
import type { CaseAboutMe } from '@parkio/types';
import { forgetAuthEmail, rememberAuthEmail } from '@/features/auth/knownEmail';
import {
  useAppealDecisions,
  useAppealSession,
  type AppealSessionControls,
  type OpenAppealSession,
} from '@/features/moderation/appeal/appealSession';
import { tr } from '@/i18n/translations';
import { apiClient } from '@/services/api';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '@/services/secureStore';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import { gatewayErrorBody, installFakeGateway, type GatewayRoute } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import SuspendedScreen from '../../../../app/(main)/suspended';

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
jest.mock('@/services/auth', () => ({ signOut: async () => ({ allDevicesRevoked: false }) }));
jest.mock('@/services/pushNotifications', () => ({ unregisterPushToken: async () => undefined }));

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
/** The appeal token the gateway gives: it must not outlive the screen's own state. */
const APPEAL_TOKEN = 'appeal-a';
const CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000e1';

const suspension: CaseAboutMe = {
  id: CASE_ID,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'SUSPEND_USER',
  resolvedAt: '2026-12-01T10:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'USER',
  spotId: null,
  appealDeadline: '2026-12-31T10:00:00Z',
};

const appealSession = {
  accessToken: APPEAL_TOKEN,
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2099-01-01T00:00:00Z',
  refreshTokenExpiresAt: null,
  refreshToken: null,
  user: { id: 'user-s', email: EMAIL, roles: ['USER'], status: 'SUSPENDED', emailVerified: true },
};

/** What the query client still holds: every mutation's and query's state, errors with their causes. */
function cachedState(queryClient: QueryClient): unknown[] {
  return [
    ...queryClient
      .getMutationCache()
      .getAll()
      .map((mutation) => mutation.state),
    ...queryClient
      .getQueryCache()
      .getAll()
      .map((query) => ({ key: query.queryKey, state: query.state })),
  ];
}

/** Whether `text` is anywhere in `value`, also in an error's cause and in non-enumerable properties. */
function holds(value: unknown, text: string, seen = new Set<unknown>(), depth = 0): boolean {
  if (typeof value === 'string') return value.includes(text);
  if (!value || typeof value !== 'object' || depth > 10 || seen.has(value)) return false;
  if (value === globalThis) return false;
  seen.add(value);
  const keys = new Set<string>(Object.getOwnPropertyNames(value));
  if (value instanceof Error) ['message', 'cause'].forEach((key) => keys.add(key));
  for (const key of keys) {
    let child: unknown;
    try {
      child = (value as Record<string, unknown>)[key];
    } catch {
      continue;
    }
    if (holds(child, text, seen, depth + 1)) return true;
  }
  return false;
}

let controls!: AppealSessionControls;
let decisions: ReturnType<typeof useAppealDecisions> | null = null;

function Reader({ session, sessionControls }: { session: OpenAppealSession; sessionControls: AppealSessionControls }) {
  const read = useAppealDecisions(session, sessionControls);
  useEffect(() => {
    decisions = read;
  });
  return null;
}

/** The suspended screen's appeal session without its form, to read what it keeps. */
function Probe({ read = false }: { read?: boolean }) {
  const current = useAppealSession();
  useEffect(() => {
    controls = current;
  });
  return read && current.session ? <Reader session={current.session} sessionControls={current} /> : null;
}

/**
 * The password typed to open an appeal session and the token it gives are used for the calls and
 * kept nowhere else (D-A1): not in the query client (whose entries outlive the screen and survive a
 * sign-out), and not inside a failed call's error, whose request carries the body and the headers.
 */
describe('appeal session: what stays in memory', () => {
  let uninstall: () => void = () => undefined;

  function gateway(routes: Record<string, GatewayRoute>) {
    const installed = installFakeGateway(routes);
    uninstall = installed.uninstall;
    return installed.seen;
  }

  function openWithPassword() {
    act(() => controls.open({ email: EMAIL, password: PASSWORD }));
  }

  beforeEach(async () => {
    decisions = null;
    __setSecureStoreBackendForTests(new MemoryBackend());
    __resetSecureStoreCoordinatorForTests();
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEpoch: 0 });
    await tokenStorage.persistSession({ accessToken: 'access-old', refreshToken: 'refresh-old', userId: 'user-s' });
    useAuthStore.setState({ status: 'suspended', user: null });
    rememberAuthEmail(EMAIL);
  });

  afterEach(() => {
    uninstall();
    uninstall = () => undefined;
    forgetAuthEmail();
    __setSecureStoreBackendForTests(null);
    __resetSecureStoreCoordinatorForTests();
  });

  it('keeps neither the password nor the appeal token in the query client once the session is open', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 200, data: [suspension] }),
    });
    const { queryClient } = renderWithProviders(<SuspendedScreen />);

    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), PASSWORD);
    fireEvent.press(screen.getByRole('button', { name: tr['auth.suspended.appeal.open'] }));
    expect(await screen.findByText(tr['reports.caseReason.ABUSE_REPORT'])).toBeTruthy();

    expect(holds(cachedState(queryClient), PASSWORD)).toBe(false);
    expect(holds(cachedState(queryClient), APPEAL_TOKEN)).toBe(false);
  });

  it('keeps no password in the query client or in the kept error after a refused password', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 401, data: gatewayErrorBody('INVALID_CREDENTIALS') }),
    });
    const { queryClient } = renderWithProviders(<Probe />);

    openWithPassword();
    await waitFor(() => expect(controls.openError).not.toBeNull());

    expect(controls.openError).toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS', traceId: 'trace-test' });
    expect(holds(controls.openError, PASSWORD)).toBe(false);
    expect(holds(cachedState(queryClient), PASSWORD)).toBe(false);
  });

  it('keeps no password in the query client or in the kept error after a network failure', async () => {
    const original = apiClient.defaults.adapter;
    // No answer: the transport error still carries the request, with its body.
    apiClient.defaults.adapter = async (config) => {
      throw Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK', config, request: {} });
    };
    uninstall = () => {
      apiClient.defaults.adapter = original;
    };
    const { queryClient } = renderWithProviders(<Probe />);

    openWithPassword();
    await waitFor(() => expect(controls.openError).not.toBeNull());

    expect(controls.openError).toBeInstanceOf(NetworkError);
    expect(holds(controls.openError, PASSWORD)).toBe(false);
    expect(holds(cachedState(queryClient), PASSWORD)).toBe(false);
  });

  it('keeps no appeal token in the query client after a failed appeal', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 200, data: [suspension] }),
      'POST /moderation/appeals': () => ({ status: 409, data: gatewayErrorBody('CASE_NOT_APPEALABLE') }),
    });
    const { queryClient } = renderWithProviders(<SuspendedScreen />);

    fireEvent.changeText(screen.getByLabelText(tr['auth.password']), PASSWORD);
    fireEvent.press(screen.getByRole('button', { name: tr['auth.suspended.appeal.open'] }));
    fireEvent.press(await screen.findByRole('button', { name: tr['reports.appeal.cta'] }));
    fireEvent.press(screen.getByRole('button', { name: tr['reports.appeal.submit'] }));
    expect(await screen.findByText(tr['reports.appeal.notAppealable'])).toBeTruthy();

    expect(holds(cachedState(queryClient), APPEAL_TOKEN)).toBe(false);
    expect(holds(cachedState(queryClient), PASSWORD)).toBe(false);
  });

  it('keeps no appeal token in the kept error of a failed decisions read', async () => {
    gateway({
      'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }),
      'GET /moderation/cases/me': () => ({ status: 503, data: gatewayErrorBody('USER_STATUS_UNAVAILABLE') }),
    });
    renderWithProviders(<Probe read />);

    openWithPassword();
    await waitFor(() => expect(decisions?.error).toBeDefined());

    expect(decisions?.error).toMatchObject({ status: 503, code: 'USER_STATUS_UNAVAILABLE' });
    expect(holds(decisions?.error, APPEAL_TOKEN)).toBe(false);
  });

  it('drops the appeal session when the app signs out', async () => {
    gateway({ 'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }) });
    renderWithProviders(<Probe />);

    openWithPassword();
    await waitFor(() => expect(controls.session).not.toBeNull());
    act(() => useAuthStore.getState().clearSession());

    expect(controls.session).toBeNull();
  });

  it('drops the appeal session when someone signs in', async () => {
    gateway({ 'POST /auth/appeal-session': () => ({ status: 200, data: appealSession }) });
    renderWithProviders(<Probe />);

    openWithPassword();
    await waitFor(() => expect(controls.session).not.toBeNull());
    const { sessionEpoch } = useAuthStore.getState();
    act(() =>
      useAuthStore.getState().setSession({
        id: 'user-n',
        email: 'driver@example.test',
        roles: ['USER'],
        status: 'ACTIVE',
      }),
    );

    // A sign-in moves only the session generation, not the sign-out counter.
    expect(useAuthStore.getState().sessionEpoch).toBe(sessionEpoch);
    expect(controls.session).toBeNull();
  });

  it('opens no session with an answer that arrives after a sign-out', async () => {
    let answer!: () => void;
    gateway({
      'POST /auth/appeal-session': () =>
        new Promise((resolve) => {
          answer = () => resolve({ status: 200, data: appealSession });
        }),
    });
    renderWithProviders(<Probe />);

    openWithPassword();
    await waitFor(() => expect(answer).toBeDefined());
    act(() => useAuthStore.getState().clearSession());
    await act(async () => {
      answer();
      await new Promise((done) => setTimeout(done, 0));
    });

    expect(controls.session).toBeNull();
    expect(controls.opening).toBe(false);
  });
});
