import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import {
  NetworkError,
  TimeoutError,
  toParkioError,
  UnauthorizedError,
  ValidationError,
} from '@parkio/api-client';
import { en, tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import ChangePasswordScreen from '../../../../app/(main)/profile/change-password';

// jest.mock calls are hoisted above the imports; the factories read these mocks only when called.
const mockCalls: string[] = [];
const mockReplace = jest.fn((href: string) => mockCalls.push(`replace ${href}`));
const mockBack = jest.fn(() => mockCalls.push('back'));
const mockChangePassword = jest.fn();
const mockSignOut = jest.fn(async () => {
  mockCalls.push('signOut');
});
const mockUnregisterPushToken = jest.fn(async () => {
  mockCalls.push('unregisterPushToken');
});
const mockRegisterForPushNotifications = jest.fn(async () => {
  mockCalls.push('registerForPushNotifications');
  return null;
});
const mockToast = jest.fn((message: string) => mockCalls.push(`toast ${message}`));
const mockHasPushRegistration = jest.fn(() => true);

const mockFocused = jest.fn();
jest.mock('@/components/ui/TextField', () => {
  const ReactLocal = jest.requireActual<typeof import('react')>('react');
  const { TextField } = jest.requireActual<typeof import('@/components/ui/TextField')>('@/components/ui/TextField');
  return {
    TextField: ReactLocal.forwardRef((props: import('@/components/ui/TextField').TextFieldProps, ref) => {
      ReactLocal.useImperativeHandle(ref, () => ({ focus: () => mockFocused(props.label) }));
      return <TextField {...props} />;
    }),
  };
});

jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: mockReplace, push: jest.fn(), back: mockBack, canGoBack: () => true }),
}));

jest.mock('@/services/api', () => ({
  authApi: { changePassword: (...args: unknown[]) => mockChangePassword(...args) },
}));

jest.mock('@/services/auth', () => ({
  signOut: () => mockSignOut(),
}));

jest.mock('@/services/pushNotifications', () => ({
  hasPushRegistration: () => mockHasPushRegistration(),
  unregisterPushToken: () => mockUnregisterPushToken(),
  registerForPushNotifications: () => mockRegisterForPushNotifications(),
}));

jest.mock('@/providers/ToastProvider', () => ({
  useToast: () => ({ show: (message: string) => mockToast(message) }),
}));

const NEW_PASSWORD = 'Fresh-password-2';

function submit() {
  fireEvent.changeText(screen.getByLabelText(tr['profile.password.current']), 'Current-password-1');
  fireEvent.changeText(screen.getByLabelText(tr['profile.password.new']), NEW_PASSWORD);
  fireEvent.press(screen.getByRole('button', { name: tr['common.save'] }));
}

/**
 * #672 (AUTH-05): a successful password change revokes every session on the server, this one
 * included. Mobile does what web does: it releases this device's push token (while the session
 * can still authorize that), signs out, and says why.
 */
describe('change password', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCalls.length = 0;
    mockHasPushRegistration.mockReturnValue(true);
  });

  function failChange() {
    mockChangePassword.mockImplementation(async () => {
      mockCalls.push('changePassword');
      throw new UnauthorizedError({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
        traceId: 'trace-test',
        timestamp: '2026-11-30T10:00:00Z',
      });
    });
  }

  it('explains the sign-out in Turkish (siz) and English', () => {
    expect(tr['profile.password.changed']).toBe(
      'Şifreniz değiştirildi ve tüm cihazlardaki oturumlarınız kapatıldı. Yeni şifrenizle tekrar giriş yapın.',
    );
    expect(en['profile.password.changed']).toBe(
      'Password changed, and your sessions on all devices were closed. Sign in again with your new password.',
    );
  });

  it('releases the push token, changes the password, signs out and explains why', async () => {
    mockChangePassword.mockImplementation(async () => {
      mockCalls.push('changePassword');
    });
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/login'));
    expect(mockChangePassword).toHaveBeenCalledWith({
      currentPassword: 'Current-password-1',
      newPassword: NEW_PASSWORD,
    });
    expect(mockCalls).toEqual([
      'unregisterPushToken',
      'changePassword',
      'signOut',
      `toast ${tr['profile.password.changed']}`,
      'replace /(auth)/login',
    ]);
    expect(mockBack).not.toHaveBeenCalled();
    expect(mockRegisterForPushNotifications).not.toHaveBeenCalled();
  });

  it('keeps the session and takes the push token back when the change fails', async () => {
    failChange();
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockRegisterForPushNotifications).toHaveBeenCalledTimes(1));
    expect(mockCalls).toEqual(['unregisterPushToken', 'changePassword', 'registerForPushNotifications']);
    expect(mockSignOut).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
    expect(mockBack).not.toHaveBeenCalled();
  });

  // From the review of #697: with no registration to give back, a failed change (e.g. a mistyped
  // current password) must not register.
  it('registers nothing after a failed change when no push token was registered', async () => {
    mockHasPushRegistration.mockReturnValue(false);
    failChange();
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(mockCalls).toEqual(['unregisterPushToken', 'changePassword']);
    expect(mockRegisterForPushNotifications).not.toHaveBeenCalled();
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});

/** MC-06: auth-service's own codes (#921) belong to a field; an older server still sends the first. */
describe('change password refusals', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each([
    ['INVALID_CREDENTIALS', 'profile.password.current', 'profile.password.currentIncorrect'],
    ['CURRENT_PASSWORD_INCORRECT', 'profile.password.current', 'profile.password.currentIncorrect'],
    ['PASSWORD_UNCHANGED', 'profile.password.new', 'apiError.PASSWORD_UNCHANGED'],
  ] as const)('%s stands at its field, which gets the focus', async (code, label, message) => {
    mockChangePassword.mockRejectedValue(
      new ValidationError(400, {
        code,
        message: 'English server text',
        traceId: 'trace-1',
        timestamp: '2026-12-23T00:00:00Z',
      }),
    );
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await screen.findByText(tr[message]);
    let field = screen.getByLabelText(tr[label]).parent;
    while (field && !within(field).queryByText(tr[label])) field = field.parent;
    expect(within(field!).getByText(tr[message])).toBeOnTheScreen();
    expect(mockFocused).toHaveBeenLastCalledWith(tr[label]);
  });
});

/**
 * The change ends this session on the server. Until the local sign-out has run, a request refused
 * because of that is the user's own doing: the sign-out window is held from the first step, and
 * given back whatever happens.
 */
describe('change password and the sign-out window', () => {
  const windowAt: Record<string, number> = {};
  const held = () => useAuthStore.getState().userSignOutsInProgress;

  beforeEach(() => {
    jest.clearAllMocks();
    mockCalls.length = 0;
    mockHasPushRegistration.mockReturnValue(true);
    for (const key of Object.keys(windowAt)) delete windowAt[key];
    mockUnregisterPushToken.mockImplementation(async () => {
      windowAt.unregisterPushToken = held();
    });
    mockSignOut.mockImplementation(async () => {
      windowAt.signOut = held();
    });
  });

  it('holds the window from the push release to the sign-out, then gives it back', async () => {
    mockChangePassword.mockImplementation(async () => {
      windowAt.changePassword = held();
    });
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockReplace).toHaveBeenCalledWith('/(auth)/login'));
    expect(windowAt).toEqual({ unregisterPushToken: 1, changePassword: 1, signOut: 1 });
    expect(held()).toBe(0);
  });

  it('gives the window back when the change is refused', async () => {
    mockChangePassword.mockRejectedValue(new NetworkError());
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));
    await act(async () => undefined);
    expect(windowAt.unregisterPushToken).toBe(1);
    expect(held()).toBe(0);
    expect(mockSignOut).not.toHaveBeenCalled();
  });
});

/** The change can take up to 30 seconds. Until its answer comes, somebody else can have signed in. */
describe('change password and another account', () => {
  const person = (id: string) => ({ id, email: `${id}@example.test`, roles: ['USER'] }) as never;

  const expired = {
    code: 'UNAUTHORIZED',
    message: 'Session ended',
    traceId: 'trace-test',
    timestamp: '2026-12-24T10:00:00Z',
  };

  function anotherSignsIn() {
    act(() => {
      useAuthStore.getState().clearSession();
      useAuthStore.getState().setSession(person('user-b'));
    });
  }

  /** Holds a step until the test lets it go. */
  function held(step: jest.Mock) {
    let settle: { resolve: () => void; reject: (error: Error) => void };
    step.mockImplementation(
      () =>
        new Promise<void>((resolve, reject) => {
          settle = { resolve, reject };
        }),
    );
    return {
      ends: () => act(async () => settle.resolve()),
      fails: (error: Error) => act(async () => settle.reject(error)),
    };
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockCalls.length = 0;
    mockHasPushRegistration.mockReturnValue(true);
    mockUnregisterPushToken.mockImplementation(async () => undefined);
    mockSignOut.mockImplementation(async () => {
      mockCalls.push('signOut');
    });
    act(() => useAuthStore.getState().setSession(person('user-a')));
  });

  afterEach(() => act(() => useAuthStore.getState().clearSession()));

  it('leaves them signed in when the password of the first was changed', async () => {
    const change = held(mockChangePassword);
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));

    anotherSignsIn();
    await change.ends();

    expect(mockCalls).toEqual([]);
    expect(useAuthStore.getState().userSignOutsInProgress).toBe(0);
  });

  it('asks for no push registration of theirs when the change of the first failed', async () => {
    const change = held(mockChangePassword);
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));

    anotherSignsIn();
    await change.fails(new NetworkError());

    expect(mockCalls).toEqual([]);
  });

  it('never sends the passwords of the first under their session', async () => {
    const release = held(mockUnregisterPushToken);
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await waitFor(() => expect(mockUnregisterPushToken).toHaveBeenCalledTimes(1));

    anotherSignsIn();
    await release.ends();

    expect(mockChangePassword).not.toHaveBeenCalled();
    expect(mockCalls).toEqual([]);
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
  });

  // The page went with the session and nothing was said: the driver could take the old password for the new one.
  it.each([
    ['during the first step', false],
    ['before the change was refused', true],
  ])('says that the session has ended when it does so %s, and leads to the sign-in', async (_when, sent) => {
    const step = held(sent ? mockChangePassword : mockUnregisterPushToken);
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await waitFor(() => expect(sent ? mockChangePassword : mockUnregisterPushToken).toHaveBeenCalledTimes(1));

    // A refresh was refused. Inside this sign-out of the person's own the store notes no reason.
    act(() => useAuthStore.getState().clearSession('expired'));
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
    await (sent ? step.fails(new UnauthorizedError(expired)) : step.ends());

    expect(mockChangePassword).toHaveBeenCalledTimes(sent ? 1 : 0);
    expect(useAuthStore.getState().sessionEndReason).toBe('expired');
    expect(mockCalls).toEqual(['replace /(auth)/login']);
    expect(useAuthStore.getState().userSignOutsInProgress).toBe(0);
  });

  // Every session is closed after a change: "your session has ended" alone would hide that the password may be new.
  it('says that the password may have changed when the session ended first and the answer is lost', async () => {
    const change = held(mockChangePassword);
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));

    act(() => useAuthStore.getState().clearSession('expired'));
    await change.fails(new NetworkError());

    expect(useAuthStore.getState().sessionEndReason).toBe('passwordOutcomeUnknown');
    expect(mockCalls).toEqual([]);
  });

  // The change closes every session: another request can be refused before the answer is here.
  it('still says that the password has changed when only the session has ended', async () => {
    const change = held(mockChangePassword);
    renderWithProviders(<ChangePasswordScreen />);
    submit();
    await waitFor(() => expect(mockChangePassword).toHaveBeenCalledTimes(1));

    act(() => useAuthStore.getState().clearSession('expired'));
    await change.ends();

    expect(mockCalls).toEqual([
      'signOut',
      `toast ${tr['profile.password.changed']}`,
      'replace /(auth)/login',
    ]);
  });
});

describe('change password errors next to the field they are about', () => {
  const body = (code: string) => ({
    code,
    message: 'English server text.',
    traceId: 'trace-test',
    timestamp: '2026-12-09T10:00:00Z',
  });
  const refusal = (code: string) => new ValidationError(400, body(code));

  beforeEach(() => {
    jest.clearAllMocks();
    mockCalls.length = 0;
    mockHasPushRegistration.mockReturnValue(false);
    mockUnregisterPushToken.mockImplementation(async () => undefined);
  });

  const hint = (label: string) => screen.getByLabelText(label).props.accessibilityHint as string | undefined;

  it('puts a refused new password under the new password, in the catalogue text', async () => {
    mockChangePassword.mockRejectedValue(refusal('WEAK_PASSWORD'));
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    await waitFor(() => expect(hint(tr['profile.password.new'])).toBe(tr['apiError.WEAK_PASSWORD']));
    expect(hint(tr['profile.password.current'])).toBeUndefined();
  });

  it('puts a wrong current password under the current password', async () => {
    mockChangePassword.mockRejectedValue(
      new UnauthorizedError({
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid email or password.',
        traceId: 'trace-test',
        timestamp: '2026-12-09T10:00:00Z',
      }),
    );
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    // Not the sign-in sentence about e-mail and password: this screen has no e-mail field.
    await waitFor(() => expect(hint(tr['profile.password.current'])).toBe('Mevcut şifre hatalı.'));
    expect(hint(tr['profile.password.new'])).toBeUndefined();
  });

  // CT-3: the server may have changed the password and closed every session before the answer was lost.
  it.each([
    ['the connection dropped', () => new NetworkError()],
    ['no answer came in time', () => new TimeoutError('timeout of 30000ms exceeded')],
    ['the gateway got no answer in time', () => toParkioError(504, body('GATEWAY_TIMEOUT'))],
    ['the gateway got a broken answer', () => toParkioError(502, undefined)],
    ['the gateway lost the service', () => toParkioError(503, body('SERVICE_UNAVAILABLE'))],
    ['a 503 does not say why', () => toParkioError(503, undefined)],
  ])('says that the password may have changed when %s, under neither field', async (_label, lost) => {
    mockChangePassword.mockRejectedValue(lost());
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    expect(await screen.findByText(/şifreniz değişmiş olabilir/)).toBeTruthy();
    expect(screen.queryByText(tr['common.error.network'])).toBeNull();
    expect(screen.queryByText(tr['common.error.timeout'])).toBeNull();
    expect(hint(tr['profile.password.current'])).toBeUndefined();
    expect(hint(tr['profile.password.new'])).toBeUndefined();
  });

  it('says no such thing when the change was turned away before it began', async () => {
    mockChangePassword.mockRejectedValue(toParkioError(503, body('SESSION_EPOCH_UNAVAILABLE')));
    renderWithProviders(<ChangePasswordScreen />);

    submit();

    expect(await screen.findByText(tr['apiError.SESSION_EPOCH_UNAVAILABLE'])).toBeOnTheScreen();
    expect(screen.queryByText(/şifreniz değişmiş olabilir/)).toBeNull();
  });

  it('leaves that word for the sign-in page, which the next refused request opens', async () => {
    useAuthStore.setState({ status: 'authenticated', sessionEndReason: null });
    mockChangePassword.mockRejectedValue(new TimeoutError('timeout of 30000ms exceeded'));
    renderWithProviders(<ChangePasswordScreen />);

    submit();
    await screen.findByText(/şifreniz değişmiş olabilir/);
    act(() => useAuthStore.getState().clearSession('expired'));

    expect(useAuthStore.getState().sessionEndReason).toBe('passwordOutcomeUnknown');
  });

  it('names the new password first in both languages, as the web does', () => {
    expect(tr['profile.password.outcomeUnknown']).toBe(
      'Yanıt alınamadı; şifreniz değişmiş olabilir. Yeni şifrenizle giriş yapın; kabul edilmezse mevcut şifreniz hâlâ geçerlidir.',
    );
    expect(en['profile.password.outcomeUnknown']).toBe(
      'We did not hear back, so your password may already have changed. Sign in with the new password; if it is not accepted, your current password still works.',
    );
  });
});
