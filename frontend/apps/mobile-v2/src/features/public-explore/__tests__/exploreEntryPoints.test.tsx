import type { ReactNode } from 'react';
import { screen } from '@testing-library/react-native';
import { tr } from '@/i18n/translations';
import { useAuthStore } from '@/state/authStore';
import { useOnboardingStore } from '@/state/onboardingStore';
import { renderWithProviders } from '@/test/renderWithProviders';

const mockPublicExplore = jest.fn(() => false);

jest.mock('@/config/env', () => ({
  appConfig: {
    appEnv: 'production',
    isProductionLike: true,
    apiBaseUrl: 'https://api.example.test/api/v1',
    get features() {
      return {
        smartReturn: true,
        municipalDiscovery: true,
        smartParkingAssistant: false,
        publicExplore: mockPublicExplore(),
      };
    },
  },
}));

jest.mock('expo-router', () => ({
  Link: ({ children }: { children: ReactNode }) => children,
  Redirect: ({ href }: { href: string }) => {
    const { Text } = require('react-native');
    return <Text testID="redirect">{href}</Text>;
  },
  useLocalSearchParams: () => ({}),
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));

jest.mock('@/services/api', () => ({
  authApi: { getRegistrationMode: jest.fn(async () => ({ mode: 'CLOSED' })) },
}));
jest.mock('@/services/productAnalytics', () => ({ trackProductEvent: jest.fn() }));
jest.mock('@/providers/ToastProvider', () => ({ useToast: () => ({ show: jest.fn() }) }));

import Index from '../../../../app/index';
import LoginScreen from '../../../../app/(auth)/login';
import RegisterScreen from '../../../../app/(auth)/register';
import WelcomeScreen from '../../../../app/(onboarding)/welcome';

const ENTRIES = [
  ['welcome', WelcomeScreen, tr['onboarding.welcome.explore']],
  ['sign-in', LoginScreen, tr['auth.login.exploreWithoutAccount']],
  ['sign-up (closed)', RegisterScreen, tr['auth.register.exploreLive']],
] as const;

/** #679 review: with Explore unavailable, no entry point sends anonymous users to it. */
describe('public Explore entry points', () => {
  it.each(ENTRIES)('the %s screen offers no Explore entry when the build has Explore off', async (_name, Screen, label) => {
    mockPublicExplore.mockReturnValue(false);
    renderWithProviders(<Screen />);
    await screen.findByText(tr['auth.login.cta'] ?? tr['onboarding.welcome.signIn']).catch(() => undefined);
    expect(screen.queryByText(label)).toBeNull();
  });

  it.each(ENTRIES)('the %s screen offers Explore when the build has it on', async (_name, Screen, label) => {
    mockPublicExplore.mockReturnValue(true);
    renderWithProviders(<Screen />);
    expect(await screen.findByText(label)).toBeTruthy();
  });

  it.each([
    [false, '/(auth)/login'],
    [true, '/(public)/explore'],
  ] as const)('an anonymous launch with Explore %s opens %s', (enabled, href) => {
    mockPublicExplore.mockReturnValue(enabled);
    useAuthStore.setState({ status: 'anonymous' });
    useOnboardingStore.setState({ completed: true });
    renderWithProviders(<Index />);
    expect(screen.getByTestId('redirect').props.children).toBe(href);
  });
});
