import { screen } from '@testing-library/react-native';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { renderWithProviders } from '@/test/renderWithProviders';
import { clearPendingAuthGateIntent, peekPendingAuthGateIntent } from '../authGateIntents';
import AuthLayout from '../../../../app/(auth)/_layout';
import MainLayout from '../../../../app/(main)/_layout';
import Index from '../../../../app/index';

// jest.mock factories are hoisted above the imports; they read this one only when called.
let mockPathname = '/';

jest.mock('expo-router', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Text } = require('react-native');
  function Stack() {
    return <Text testID="stack">stack</Text>;
  }
  Stack.Screen = function StackScreen() {
    return null;
  };
  return {
    Redirect: ({ href }: { href: unknown }) => <Text testID="redirect">{JSON.stringify(href)}</Text>,
    Stack,
    usePathname: () => mockPathname,
  };
});

const SPOT = '3f2b8c1e-5d47-4a90-9b6e-0c1d2e3f4a5b';
const SPOT_PAGE = { pathname: '/(main)/spots/[id]', params: { id: SPOT } };
const MAP = '/(main)/(tabs)/map';

const user = {
  id: 'user-a',
  email: 'a@parkio.test',
  roles: ['USER'],
  status: 'ACTIVE',
  emailVerified: true,
} as never;

/** Renders one route file at an address and says where it leads (null: it stays). */
function leadsTo(Screen: () => React.ReactElement, pathname: string): unknown {
  mockPathname = pathname;
  const view = renderWithProviders(<Screen />);
  const redirect = screen.queryByTestId('redirect');
  const href: unknown = redirect ? JSON.parse(redirect.props.children as string) : null;
  view.unmount();
  return href;
}

/**
 * MB-6: `https://app.parkio.dev/spots/{id}` opens the app at the spot. Without a session the
 * layout leads away from it; the web keeps the address (`?return=`), and so does the app.
 */
describe('a shared spot link pressed without a session', () => {
  beforeEach(() => {
    clearPendingAuthGateIntent();
    useOnboardingStore.setState({ completed: true });
    useAuthStore.setState({ status: 'anonymous', user: null, sessionEndReason: null });
  });

  it('opens the spot after the sign-in', () => {
    expect(leadsTo(MainLayout, `/spots/${SPOT}`)).toBe('/(onboarding)/welcome');

    useAuthStore.getState().setSession(user);

    expect(leadsTo(AuthLayout, '/login')).toEqual(SPOT_PAGE);
  });

  it('opens the spot once the stored session is open', () => {
    useAuthStore.setState({ status: 'restorePending' });
    expect(leadsTo(MainLayout, `/spots/${SPOT}`)).toBe('/session-restore');

    useAuthStore.getState().setRefreshedSession(user);

    expect(leadsTo(Index, '/')).toEqual(SPOT_PAGE);
  });

  it('opens it once: with the spot on screen, the entry route leads to the map again', () => {
    leadsTo(MainLayout, `/spots/${SPOT}`);
    useAuthStore.getState().setSession(user);

    expect(leadsTo(MainLayout, `/spots/${SPOT}`)).toBeNull();

    expect(leadsTo(Index, '/')).toBe(MAP);
  });

  it.each(['/profile', '/spots/not-an-id', `/spots/${SPOT}/more`, '/spots/'])(
    'keeps only the address of a spot, not %s',
    (pathname) => {
      leadsTo(MainLayout, pathname);

      expect(peekPendingAuthGateIntent()).toBeNull();
      useAuthStore.getState().setSession(user);
      expect(leadsTo(AuthLayout, '/login')).toBe(MAP);
    },
  );

  it('keeps nothing for a suspended account, which cannot open it', () => {
    useAuthStore.setState({ status: 'suspended', user });

    expect(leadsTo(MainLayout, `/spots/${SPOT}`)).toBe('/(main)/suspended');

    expect(peekPendingAuthGateIntent()).toBeNull();
  });
});
