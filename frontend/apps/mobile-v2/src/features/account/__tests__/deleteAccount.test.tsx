import { useEffect as mockUseEffect } from 'react';
import { BackHandler } from 'react-native';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { refreshSession } from '@parkio/api-client';
import DeleteAccountScreen from '../../../../app/(main)/profile/delete-account';
import AccountDeletionScreen from '../../../../app/(auth)/account-deletion';
import MainLayout from '../../../../app/(main)/_layout';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';
import { accountDeletionOutcome } from '@/features/account/deleteAccount';
import { en, tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import {
  __resetSecureStoreCoordinatorForTests,
  __setSecureStoreBackendForTests,
  type SecureStoreBackend,
} from '@/services/secureStore';
import { usersApi } from '@/services/api';
import { signOut } from '@/services/auth';
import { tokenStorage } from '@/services/tokenStorage';
import { useAuthStore } from '@/state/authStore';
import {
  gatewayErrorBody,
  installFakeGateway,
  type GatewayReply,
  type GatewayRequest,
  type GatewayRoute,
} from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockReplace = jest.fn();
const mockPush = jest.fn();
const mockBack = jest.fn();
const mockRedirect = jest.fn();
let mockFocus: (() => void) | null = null;
let mockGesture: boolean | undefined;
const mockHasPushRegistration = jest.fn(() => false);
const mockRegister = jest.fn(async () => null);
const mockUnregister = jest.fn(async () => undefined);
const mockDismissDelivered = jest.fn(async () => undefined);

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: mockPush, back: mockBack, canGoBack: () => true }),
  Redirect: ({ href }: { href: string }) => {
    mockRedirect(href);
    return null;
  },
  Stack: Object.assign(() => null, {
    Screen: ({ options }: { options?: { gestureEnabled?: boolean } }) => {
      if (options) mockGesture = options.gestureEnabled;
      return null;
    },
  }),
  usePathname: () => '/profile/delete-account',
  useFocusEffect: (effect: () => void) => {
    mockFocus = effect;
    mockUseEffect(effect, [effect]);
  },
}));

jest.mock('@/services/pushNotifications', () => ({
  hasPushRegistration: () => mockHasPushRegistration(),
  registerForPushNotifications: () => mockRegister(),
  unregisterPushToken: () => mockUnregister(),
  dismissDeliveredNotifications: () => mockDismissDelivered(),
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

const person = (id: string) =>
  ({ id, email: `${id}@parkio.dev`, roles: ['USER'], status: 'ACTIVE', emailVerified: true }) as never;

async function signIn(id: string) {
  await tokenStorage.persistSession({ accessToken: `access-${id}`, refreshToken: `refresh-${id}`, userId: id });
  useAuthStore.getState().setSession(person(id));
}

const STATUS = 'GET /account/deletion-status';
const DELETE = 'DELETE /account';
const none: GatewayRoute = () => ({ status: 200, data: { erasureRequestId: null, status: 'NONE' } });
const started: GatewayReply = {
  status: 202,
  data: { erasureRequestId: '7f0e8f0a-1111-4222-8333-444455556666', status: 'IN_PROGRESS' },
};
const refused = (status: number, code: string, headers?: Record<string, string>): GatewayReply => ({
  status,
  data: gatewayErrorBody(code),
  headers,
});

/** Lets a test answer a request when it wants to. */
function held() {
  let answer: (reply: GatewayReply) => void = () => undefined;
  const reply = new Promise<GatewayReply>((resolve) => {
    answer = resolve;
  });
  return { route: () => reply, answer: (value: GatewayReply) => answer(value) };
}

let uninstall: () => void = () => undefined;
let seen: GatewayRequest[] = [];
const calls = (call: string) => seen.filter((request) => request.call === call);

function gateway(routes: Record<string, GatewayRoute>) {
  uninstall();
  const installed = installFakeGateway({
    [STATUS]: none,
    'POST /auth/logout': () => ({ status: 204 }),
    'POST /auth/refresh-token': () => refused(401, 'REFRESH_TOKEN_REVOKED'),
    ...routes,
  });
  uninstall = installed.uninstall;
  seen = installed.seen;
}

const passwordField = () => screen.getByLabelText(tr['accountDeletion.passwordLabel']);
const submitButton = () => screen.getByRole('button', { name: tr['accountDeletion.submit'] });
const outcome = () => accountDeletionOutcome(useAuthStore.getState());

async function openAndSubmit() {
  renderWithProviders(<DeleteAccountScreen />);
  fireEvent.changeText(await screen.findByLabelText(tr['accountDeletion.passwordLabel']), 'My-password-1');
  fireEvent.press(submitButton());
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockHasPushRegistration.mockReturnValue(false);
  __setSecureStoreBackendForTests(new MemoryBackend());
  __resetSecureStoreCoordinatorForTests();
  useAuthStore.setState({
    status: 'anonymous',
    user: null,
    // The counters keep running, as in the app: what one test's session leaves is not the next one's.
    sessionEndReason: null,
    userSignOutsInProgress: 0,
  });
  await signIn('user-a');
});

afterEach(() => {
  uninstall();
  uninstall = () => undefined;
  __setSecureStoreBackendForTests(null);
  __resetSecureStoreCoordinatorForTests();
});

describe('the entry on the profile', () => {
  const profileRoutes: Record<string, GatewayRoute> = {
    'GET /users/me': () => ({
      status: 200,
      data: { id: 'user-a', displayName: 'Ayşe', email: 'user-a@parkio.dev', createdAt: '2026-01-01T09:00:00Z' },
    }),
    'GET /users/me/stats': () => ({
      status: 200,
      data: { trustScore: 90, trustBand: 'HIGH_TRUST', totalPoints: 10, currentLevel: 1 },
    }),
    'GET /notifications/me/unread-count': () => ({ status: 200, data: { count: 0 } }),
  };
  const entry = () => screen.queryByRole('button', { name: tr['accountDeletion.entry'] });
  const openProfile = async () => {
    renderWithProviders(
      <ToastProvider>
        <ProfileScreen />
      </ToastProvider>,
    );
    await screen.findByText('Ayşe');
    await waitFor(() => expect(calls(STATUS)).toHaveLength(1));
    await act(async () => undefined);
  };

  it('opens the deletion screen when the server offers it', async () => {
    gateway(profileRoutes);
    await openProfile();
    fireEvent.press(await screen.findByRole('button', { name: tr['accountDeletion.entry'] }));
    expect(mockPush).toHaveBeenCalledWith('/(main)/profile/delete-account');
  });

  it.each([
    ['the switch is off', () => refused(403, 'ACCOUNT_ERASURE_DISABLED')],
    ['the server fails', () => refused(500, 'INTERNAL_ERROR')],
    ['there is no connection', () => Promise.reject(new Error('Network Error'))],
  ])('is not there, without a word or a repeat, when %s', async (_name, route) => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
    gateway({ ...profileRoutes, [STATUS]: route });
    await openProfile();
    expect(entry()).toBeNull();
    expect(calls(STATUS)).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();
  });

  it('asks again when the profile is shown again', async () => {
    let answer = refused(503, 'SERVICE_UNAVAILABLE');
    gateway({ ...profileRoutes, [STATUS]: () => answer });
    await openProfile();
    expect(entry()).toBeNull();
    answer = { status: 200, data: { erasureRequestId: null, status: 'NONE' } };
    await act(async () => mockFocus?.());
    expect(await screen.findByRole('button', { name: tr['accountDeletion.entry'] })).toBeTruthy();
  });
});

describe('the deletion screen', () => {
  it('goes back to the profile when the server does not offer deletion', async () => {
    gateway({ [STATUS]: () => refused(403, 'ACCOUNT_ERASURE_DISABLED') });
    renderWithProviders(<DeleteAccountScreen />);
    // A link can open the screen: nothing names the feature before the server offers it.
    expect(screen.queryByText(tr['accountDeletion.title'])).toBeNull();
    await waitFor(() => expect(mockRedirect).toHaveBeenCalledWith('/(main)/(tabs)/profile'));
    expect(screen.queryByText(tr['accountDeletion.submit'])).toBeNull();
  });

  it('says what goes and what stays before it asks for the password', async () => {
    gateway({});
    renderWithProviders(<DeleteAccountScreen />);
    await screen.findByLabelText(tr['accountDeletion.passwordLabel']);
    for (const key of ['goneProfile', 'goneParking', 'gonePhotos', 'gonePoints', 'staysSpots', 'effect'] as const) {
      expect(screen.getByText(tr[`accountDeletion.${key}`])).toBeTruthy();
    }
    for (const key of ['goneTitle', 'staysTitle', 'effectTitle'] as const) {
      expect(screen.getByRole('header', { name: tr[`accountDeletion.${key}`] })).toBeTruthy();
    }
    expect(passwordField().props.autoComplete).toBe('current-password');
    expect(passwordField().props.secureTextEntry).toBe(true);
    expect(submitButton().props.accessibilityState.disabled).toBe(true);
    fireEvent.press(screen.getByRole('button', { name: tr['accountDeletion.cancel'] }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(calls(DELETE)).toHaveLength(0);
  });

  it('sends one request for a double press, signs this device out and keeps the outcome', async () => {
    const onBack = jest.spyOn(BackHandler, 'addEventListener');
    const answer = held();
    gateway({ [DELETE]: answer.route });
    renderWithProviders(<DeleteAccountScreen />);
    fireEvent.changeText(await screen.findByLabelText(tr['accountDeletion.passwordLabel']), 'My-password-1');
    const press = submitButton().props.onClick as (event: unknown) => void;
    act(() => {
      press({ stopPropagation: () => undefined });
      press({ stopPropagation: () => undefined });
    });
    await waitFor(() => expect(calls(DELETE)).toHaveLength(1));
    expect(calls(DELETE)[0].body).toEqual({ password: 'My-password-1' });
    // Leaving now would look as if the request had been taken back, and hide its answer.
    expect(screen.queryByRole('button', { name: tr['common.back'] })).toBeNull();
    expect(mockGesture).toBe(false);
    expect(onBack.mock.calls.map(([, handler]) => handler())).toEqual([true]);
    expect(
      screen.getByRole('button', { name: tr['accountDeletion.cancel'] }).props.accessibilityState.disabled,
    ).toBe(true);
    expect(outcome()).toBeNull();

    await act(async () => answer.answer(started));
    await waitFor(() => expect(outcome()).toBe('started'));
    expect(calls(DELETE)).toHaveLength(1);
    expect(useAuthStore.getState().status).toBe('anonymous');
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
    expect(useAuthStore.getState().userSignOutsInProgress).toBe(0);
    expect(tokenStorage.getRefreshToken()).toBeNull();
    expect(mockUnregister).toHaveBeenCalledTimes(1);
    // The clean-up of what the person leaves on the device (perUserState).
    expect(mockDismissDelivered).toHaveBeenCalled();
  });

  it('treats a deletion that is already running as started', async () => {
    gateway({ [DELETE]: () => refused(403, 'ACCOUNT_ERASURE_IN_PROGRESS') });
    await openAndSubmit();
    await waitFor(() => expect(outcome()).toBe('started'));
    expect(useAuthStore.getState().status).toBe('anonymous');
  });

  it.each([
    [400, 'CURRENT_PASSWORD_INCORRECT'],
    [401, 'INVALID_CREDENTIALS'],
  ])('puts a wrong password (%s %s) at the field, empties it and stays signed in', async (status, code) => {
    mockHasPushRegistration.mockReturnValue(true);
    gateway({ [DELETE]: () => refused(status, code) });
    await openAndSubmit();
    await waitFor(() =>
      expect(passwordField().props.accessibilityHint).toBe(tr['accountDeletion.wrongPassword']),
    );
    expect(passwordField().props.value).toBe('');
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().userSignOutsInProgress).toBe(0);
    expect(calls('POST /auth/refresh-token')).toHaveLength(0);
    expect(mockRegister).toHaveBeenCalledTimes(1);
  });

  it('says the lock and its wait in the words of the password change', async () => {
    gateway({ [DELETE]: () => refused(429, 'RATE_LIMITED', { 'retry-after': '300' }) });
    await openAndSubmit();
    const text = `${tr['apiError.RATE_LIMITED']} ${tr['common.error.retryAfterMinutes'].replace('{minutes}', '5')}`;
    expect(await screen.findByText(text)).toBeTruthy();
    expect(passwordField().props.accessibilityHint).toBeUndefined();
    expect(useAuthStore.getState().status).toBe('authenticated');
  });

  it('says that the last super admin cannot be deleted, and stays signed in', async () => {
    mockHasPushRegistration.mockReturnValue(true);
    gateway({ [DELETE]: () => refused(409, 'LAST_SUPER_ADMIN') });
    await openAndSubmit();
    expect(await screen.findByText(tr['apiError.LAST_SUPER_ADMIN'])).toBeTruthy();
    expect(screen.queryByText(tr['accountDeletion.unknown'])).toBeNull();
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(outcome()).toBeNull();
    expect(mockRegister).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['no answer', () => Promise.reject(new Error('Network Error'))],
    ['a server error', () => refused(503, 'DURABLE_RECORDING_UNAVAILABLE')],
    ['two requests at once', () => refused(409, 'CONFLICT')],
  ])('claims nothing after %s, and the same request can be sent again', async (_name, first) => {
    let route: GatewayRoute = first as GatewayRoute;
    gateway({ [DELETE]: (request) => route(request) });
    await openAndSubmit();
    expect(await screen.findByText(tr['accountDeletion.unknown'])).toBeTruthy();
    expect(passwordField().props.value).toBe('My-password-1');
    expect(useAuthStore.getState().status).toBe('authenticated');

    route = () => started;
    fireEvent.press(submitButton());
    await waitFor(() => expect(outcome()).toBe('started'));
    expect(calls(DELETE)).toHaveLength(2);
  });

  it.each([
    ['the retry', DELETE],
    ['another request', 'GET /users/me'],
  ])('says "probably started" when %s after a lost answer finds the session gone', async (_name, call) => {
    mockHasPushRegistration.mockReturnValue(true);
    let route: GatewayRoute = () => Promise.reject(new Error('Network Error'));
    gateway({ [DELETE]: (request) => route(request), 'GET /users/me': () => refused(401, 'TOKEN_REVOKED') });
    await openAndSubmit();
    expect(await screen.findByText(tr['accountDeletion.unknown'])).toBeTruthy();
    // The account may be gone: this device does not register for its messages again.
    expect(mockRegister).not.toHaveBeenCalled();
    mockDismissDelivered.mockClear();

    if (call === DELETE) {
      route = () => refused(401, 'TOKEN_REVOKED');
      fireEvent.press(submitButton());
    } else {
      await act(async () => {
        await usersApi.getMyProfile().catch(() => undefined);
      });
    }
    await waitFor(() => expect(outcome()).toBe('probablyStarted'));
    // Not "your session ended", and the same clean-up as after a 202.
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
    await waitFor(() => expect(mockDismissDelivered).toHaveBeenCalled());
    renderWithProviders(<AccountDeletionScreen />);
    expect(screen.getByRole('header', { name: tr['accountDeletion.sessionEndedTitle'] })).toBeTruthy();
    expect(screen.getByText(tr['accountDeletion.sessionEndedBody'])).toBeTruthy();
  });

  it('says nothing about a deletion when the person signs out after a lost answer', async () => {
    gateway({ [DELETE]: () => Promise.reject(new Error('Network Error')) });
    await openAndSubmit();
    expect(await screen.findByText(tr['accountDeletion.unknown'])).toBeTruthy();
    await act(async () => {
      await signOut();
    });
    expect(outcome()).toBeNull();
  });

  it('forgets a lost answer once a refresh succeeds: a deletion would have revoked it', async () => {
    gateway({
      [DELETE]: () => Promise.reject(new Error('Network Error')),
      'POST /auth/refresh-token': () => ({
        status: 200,
        data: { accessToken: 'access-new', refreshToken: 'refresh-new', user: person('user-a') },
      }),
    });
    await openAndSubmit();
    expect(await screen.findByText(tr['accountDeletion.unknown'])).toBeTruthy();
    await act(async () => {
      await refreshSession();
    });
    expect(useAuthStore.getState().status).toBe('authenticated');
    act(() => useAuthStore.getState().clearSession('expired'));
    expect(outcome()).toBeNull();
    expect(useAuthStore.getState().sessionEndReason).toBe('expired');
  });

  it('treats a first request that is refused with the session as an ordinary end of the session', async () => {
    gateway({ [DELETE]: () => refused(401, 'TOKEN_REVOKED') });
    await openAndSubmit();
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/login'));
    expect(outcome()).toBeNull();
    expect(useAuthStore.getState().sessionEndReason).toBe('expired');
  });

  it('never sends the password under the session of somebody who signed in meanwhile', async () => {
    let release: () => void = () => undefined;
    mockUnregister.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => resolve(undefined);
        }),
    );
    gateway({ [DELETE]: () => started });
    await openAndSubmit();
    await waitFor(() => expect(mockUnregister).toHaveBeenCalled());
    act(() => useAuthStore.getState().clearSession());
    await act(async () => signIn('user-b'));
    await act(async () => release());
    await waitFor(() => expect(useAuthStore.getState().userSignOutsInProgress).toBe(0));
    expect(calls(DELETE)).toHaveLength(0);
    expect(useAuthStore.getState().user?.id).toBe('user-b');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('says that the deletion has started when the session ended before the answer came', async () => {
    const answer = held();
    gateway({ [DELETE]: answer.route });
    await openAndSubmit();
    await waitFor(() => expect(calls(DELETE)).toHaveLength(1));
    act(() => useAuthStore.getState().clearSession('expired'));
    await act(async () => answer.answer(started));
    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/account-deletion'));
    expect(outcome()).toBe('started');
    expect(mockDismissDelivered).toHaveBeenCalled();
  });

  it.each([
    ['started', started],
    ['refused', refused(401, 'TOKEN_REVOKED')],
  ])('leaves the next account alone when a late answer says %s', async (_name, reply) => {
    mockHasPushRegistration.mockReturnValue(true);
    const answer = held();
    gateway({ [DELETE]: answer.route });
    await openAndSubmit();
    await waitFor(() => expect(calls(DELETE)).toHaveLength(1));
    act(() => useAuthStore.getState().clearSession());
    await act(async () => signIn('user-b'));

    await act(async () => answer.answer(reply));
    await act(async () => undefined);
    await waitFor(() => expect(useAuthStore.getState().userSignOutsInProgress).toBe(0));
    expect(useAuthStore.getState().status).toBe('authenticated');
    expect(useAuthStore.getState().user?.id).toBe('user-b');
    expect(tokenStorage.getRefreshToken()).toBe('refresh-user-b');
    expect(outcome()).toBeNull();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockRegister).not.toHaveBeenCalled();
    // Nothing of the next account is cleaned up either.
    expect(mockDismissDelivered).not.toHaveBeenCalled();
    expect(calls('POST /auth/logout')).toHaveLength(0);
  });
});

describe('the signed-out page', () => {
  it('is where the signed-in part of the app leads after a deletion, and only then', async () => {
    gateway({ [DELETE]: () => started });
    await openAndSubmit();
    await waitFor(() => expect(outcome()).toBe('started'));
    renderWithProviders(<MainLayout />);
    expect(mockRedirect).toHaveBeenLastCalledWith('/(auth)/account-deletion');

    await act(async () => signIn('user-a'));
    act(() => useAuthStore.getState().clearSession());
    await waitFor(() => expect(mockRedirect).toHaveBeenLastCalledWith('/(onboarding)/welcome'));
  });

  it('says that the deletion has started, and leads to sign-in', async () => {
    gateway({ [DELETE]: () => started });
    await openAndSubmit();
    await waitFor(() => expect(outcome()).toBe('started'));
    renderWithProviders(<AccountDeletionScreen />);
    expect(screen.getByRole('header', { name: tr['accountDeletion.startedTitle'] })).toBeTruthy();
    expect(screen.getByText(tr['accountDeletion.startedBody'])).toBeTruthy();
    fireEvent.press(screen.getByRole('button', { name: tr['auth.login.cta'] }));
    expect(mockReplace).toHaveBeenCalledWith('/(auth)/login');
  });

  it('leads to sign-in when nothing was asked, or the outcome was another session’s', async () => {
    renderWithProviders(<AccountDeletionScreen />);
    expect(mockRedirect).toHaveBeenLastCalledWith('/(auth)/login');

    gateway({ [DELETE]: () => started });
    await openAndSubmit();
    await waitFor(() => expect(outcome()).toBe('started'));
    await act(async () => signIn('user-b'));
    act(() => useAuthStore.getState().clearSession());
    expect(outcome()).toBeNull();
  });
});

describe('the texts', () => {
  it('come from the shared catalogue in both languages', () => {
    expect(tr['accountDeletion.submit']).toBe('Hesabımı kalıcı olarak sil');
    expect(en['accountDeletion.submit']).toBe('Delete my account for good');
  });
});
