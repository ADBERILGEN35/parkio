import { act, screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import LoginScreen from '../../../../app/(auth)/login';
import MainLayout from '../../../../app/(main)/_layout';
import Index from '../../../../app/index';

// jest.mock factories are hoisted above the imports, so they may only reach modules through require.
jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  function Stack() {
    return <Text testID="main-stack">stack</Text>;
  }
  Stack.Screen = function StackScreen() {
    return null;
  };
  return {
    Link: ({ children }: { children: unknown }) => children,
    Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text>,
    Stack,
    usePathname: () => '/map',
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  };
});

jest.mock('@/services/api', () => ({
  authApi: {
    login: jest.fn(),
    getRegistrationMode: jest.fn(async () => ({ mode: 'OPEN' })),
    resendVerification: jest.fn(async () => undefined),
  },
}));
jest.mock('@/services/auth', () => ({
  adoptSession: jest.fn(async () => undefined),
  SessionPersistenceFailure: class SessionPersistenceFailure extends Error {},
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

const user = {
  id: 'user-a',
  email: 'a@parkio.test',
  roles: ['USER'],
  status: 'ACTIVE',
  emailVerified: true,
} as never;

/**
 * A session the server ends while the app is open (expired, revoked elsewhere) leads to sign-in
 * with a message, not to the first-run welcome screen without one. A user's own sign-out does not.
 */
describe('a session that ends without the user signing out', () => {
  beforeEach(() => {
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEndReason: null });
    useOnboardingStore.setState({ completed: true });
    useAuthStore.getState().setSession(user);
  });

  it('leads from a main screen to sign-in, which says the session ended, once', async () => {
    useAuthStore.getState().clearSession('expired');

    renderWithProviders(<MainLayout />);
    expect(screen.getByTestId('redirect')).toHaveTextContent('/(auth)/login');
    screen.unmount();

    renderWithProviders(<LoginScreen />);
    expect(await screen.findByText(tr['auth.login.sessionEnded'])).toBeOnTheScreen();
    screen.unmount();

    renderWithProviders(<LoginScreen />);
    await screen.findByText(tr['auth.login.title']);
    expect(screen.queryByText(tr['auth.login.sessionEnded'])).toBeNull();
  });

  it('leads from the entry route to sign-in too, after a restore was refused', () => {
    useAuthStore.setState({ status: 'restorePending' });
    useAuthStore.getState().clearSession('expired');

    renderWithProviders(<Index />);
    expect(screen.getByTestId('redirect')).toHaveTextContent('/(auth)/login');
  });

  it('leads to the welcome screen, with no message, after the user signs out', async () => {
    useAuthStore.getState().clearSession();

    renderWithProviders(<MainLayout />);
    expect(screen.getByTestId('redirect')).toHaveTextContent('/(onboarding)/welcome');
    screen.unmount();

    renderWithProviders(<LoginScreen />);
    await screen.findByText(tr['auth.login.title']);
    expect(screen.queryByText(tr['auth.login.sessionEnded'])).toBeNull();
  });

  // CT-3: the lost answer may have been "changed", which ends every session, this one included.
  it.each([
    ['an ordinary request is refused', false],
    ['the change is sent again, inside its own sign-out window', true],
  ])('names the new password after an unanswered password change when %s', async (_label, again) => {
    const { notePasswordOutcomeUnknown, sessionGeneration } = useAuthStore.getState();
    notePasswordOutcomeUnknown(sessionGeneration);
    const release = again ? useAuthStore.getState().beginUserSignOut() : () => undefined;
    useAuthStore.getState().clearSession('expired');
    release();

    renderWithProviders(<MainLayout />);
    expect(screen.getByTestId('redirect')).toHaveTextContent('/(auth)/login');
    screen.unmount();

    renderWithProviders(<LoginScreen />);
    expect(await screen.findByText(/şifreniz değişmiş olabilir/)).toBeOnTheScreen();
    expect(screen.queryByText(tr['auth.login.sessionEnded'])).toBeNull();
  });

  it.each([
    ['a refresh that still works', () => useAuthStore.getState().setRefreshedSession(user)],
    ['a new sign-in', () => useAuthStore.getState().setSession(user)],
  ])('forgets the unanswered password change after %s', async (_label, proof) => {
    const { notePasswordOutcomeUnknown, sessionGeneration } = useAuthStore.getState();
    notePasswordOutcomeUnknown(sessionGeneration);
    proof();
    useAuthStore.getState().clearSession('expired');

    renderWithProviders(<LoginScreen />);
    expect(await screen.findByText(tr['auth.login.sessionEnded'])).toBeOnTheScreen();
  });

  it('names it on the open sign-in page too, when another request ended the session first', async () => {
    const { notePasswordOutcomeUnknown, sessionGeneration, beginUserSignOut } = useAuthStore.getState();
    const release = beginUserSignOut();
    useAuthStore.getState().clearSession('expired');
    renderWithProviders(<LoginScreen />);
    expect(screen.queryByText(/şifreniz değişmiş olabilir/)).toBeNull();

    act(() => {
      notePasswordOutcomeUnknown(sessionGeneration);
      release();
    });

    expect(await screen.findByText(/şifreniz değişmiş olabilir/)).toBeOnTheScreen();
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
  });

  it('does not tell it to another account that signed in meanwhile', () => {
    const { notePasswordOutcomeUnknown, sessionGeneration, clearSession, setSession } = useAuthStore.getState();
    clearSession();
    setSession({ ...(user as object), id: 'user-b' } as never);

    notePasswordOutcomeUnknown(sessionGeneration);
    clearSession('expired');

    expect(useAuthStore.getState().sessionEndReason).toBe('expired');
  });

  it('says nothing when a cold start finds its stored session refused', () => {
    useAuthStore.setState({ status: 'bootstrapping', user: null });
    useAuthStore.getState().clearSession('expired');

    expect(useAuthStore.getState().sessionEndReason).toBeNull();
  });
});
