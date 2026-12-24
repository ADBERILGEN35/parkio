import type { ReactNode } from 'react';
import { screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import RegisterScreen from '../../../../app/(auth)/register';
import MainLayout from '../../../../app/(main)/_layout';

const mockRegister = jest.fn();
const mockGetRegistrationMode = jest.fn();
const mockPathname = jest.fn(() => '/map');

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
    Link: ({ children }: { children: ReactNode }) => children,
    Redirect: ({ href }: { href: string }) => <Text testID="redirect">{href}</Text>,
    Stack,
    usePathname: () => mockPathname(),
    useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
  };
});

jest.mock('@/services/api', () => ({
  authApi: {
    getRegistrationMode: (...args: unknown[]) => mockGetRegistrationMode(...args),
    register: (...args: unknown[]) => mockRegister(...args),
  },
}));

jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));

/**
 * #670 (AUTH-02): an INVITE registration needs the invitation link's token, which this app cannot
 * receive. Mobile therefore offers sign-up only in OPEN mode, and explains the invitation path.
 */
describe('registration modes', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('explains the invitation link instead of showing a form that cannot succeed', async () => {
    mockGetRegistrationMode.mockResolvedValue({ mode: 'INVITE' });
    renderWithProviders(<RegisterScreen />);

    expect(await screen.findByText(tr['auth.register.inviteTitle'])).toBeOnTheScreen();
    expect(screen.getByText(tr['auth.register.inviteBody'])).toBeOnTheScreen();
    expect(screen.getByRole('button', { name: tr['auth.register.loginLink'] })).toBeOnTheScreen();
    expect(screen.queryByLabelText(tr['auth.email'])).toBeNull();
    expect(screen.queryByRole('button', { name: tr['auth.register.cta'] })).toBeNull();
    expect(mockRegister).not.toHaveBeenCalled();
  });

  it('keeps the form in OPEN mode', async () => {
    mockGetRegistrationMode.mockResolvedValue({ mode: 'OPEN' });
    renderWithProviders(<RegisterScreen />);

    expect(await screen.findByLabelText(tr['auth.email'])).toBeOnTheScreen();
    expect(screen.queryByText(tr['auth.register.inviteTitle'])).toBeNull();
  });
});

/**
 * #670 (AUTH-04): a 403 for an account that is not active marks the session suspended while a tab
 * is open. The main layout then leaves that tab for the suspended wall, as web does.
 */
describe('main layout for a suspended session', () => {
  afterEach(() => {
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  it('sends a session suspended mid-session from its tab to the suspended wall', () => {
    mockPathname.mockReturnValue('/map');
    useAuthStore.setState({ status: 'suspended' });

    renderWithProviders(<MainLayout />);

    expect(screen.getByTestId('redirect')).toHaveTextContent('/(main)/suspended');
    expect(screen.queryByTestId('main-stack')).toBeNull();
  });

  it('renders the suspended wall itself', () => {
    mockPathname.mockReturnValue('/suspended');
    useAuthStore.setState({ status: 'suspended' });

    renderWithProviders(<MainLayout />);

    expect(screen.getByTestId('main-stack')).toBeOnTheScreen();
    expect(screen.queryByTestId('redirect')).toBeNull();
  });

  // MB-27: parkio-v2://suspended told an active person that the account was suspended.
  it('leads an active person from the wall to the map', () => {
    mockPathname.mockReturnValue('/suspended');
    useAuthStore.setState({ status: 'authenticated' });

    renderWithProviders(<MainLayout />);

    expect(screen.getByTestId('redirect')).toHaveTextContent('/(main)/(tabs)/map');
    expect(screen.queryByTestId('main-stack')).toBeNull();
  });

  it('keeps an active session on its tab', () => {
    mockPathname.mockReturnValue('/map');
    useAuthStore.setState({ status: 'authenticated' });

    renderWithProviders(<MainLayout />);

    expect(screen.getByTestId('main-stack')).toBeOnTheScreen();
    expect(screen.queryByTestId('redirect')).toBeNull();
  });
});
