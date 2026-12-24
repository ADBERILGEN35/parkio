import { screen } from '@testing-library/react-native';
import { appConfig, type AppEnvironment } from '@/config/env';
import { tr } from '@/i18n/translations';
import { ToastProvider } from '@/providers/ToastProvider';
import { useAuthStore } from '@/state/authStore';
import { installFakeGateway } from '@/test/fakeGateway';
import { renderWithProviders } from '@/test/renderWithProviders';
import ProfileScreen from '../../../../app/(main)/(tabs)/profile';
import AboutScreen from '../../../../app/(main)/profile/about';
import SmartReturnScreen from '../../../../app/(main)/smart-return';

jest.mock('expo-application', () => ({ nativeApplicationVersion: '1.4.2', nativeBuildVersion: '17' }));
jest.mock('expo-location', () => ({
  getForegroundPermissionsAsync: async () => ({ granted: false, canAskAgain: true }),
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn(), back: jest.fn(), canGoBack: () => true }),
  useFocusEffect: jest.fn(),
}));
jest.mock('@/features/map/MapSurface', () => ({ MapSurface: () => null }));

const STORE: AppEnvironment = 'production';
const TEST: AppEnvironment = 'hosted-beta';
const original = { appEnv: appConfig.appEnv, smartReturn: appConfig.features.smartReturn };

/** Both stores refuse an app that calls itself a beta or a test (App Review Guideline 2.2). */
describe('the stage of the build on its pages', () => {
  let uninstall: () => void = () => undefined;
  const settings = {
    enabled: true,
    homeLatitude: 38.42,
    homeLongitude: 27.14,
    homeLabel: 'Ev',
    defaultReturnTime: '18:00:00',
    reminderLeadMinutes: 30,
  };

  beforeEach(() => {
    uninstall = installFakeGateway({
      'GET /users/me': () => ({ status: 200, data: { id: 'user-a', displayName: 'Ayşe' } }),
      'GET /users/me/stats': () => ({ status: 200, data: { trustScore: 40, totalPoints: 10, currentLevel: 1 } }),
      'GET /users/me/smart-return': () => ({ status: 200, data: settings }),
    }).uninstall;
    useAuthStore.setState({
      status: 'authenticated',
      user: { id: 'user-a', email: 'driver@parkio.test', roles: ['USER'] } as never,
    });
    appConfig.features.smartReturn = true;
  });

  afterEach(() => {
    uninstall();
    appConfig.appEnv = original.appEnv;
    appConfig.features.smartReturn = original.smartReturn;
    useAuthStore.setState({ status: 'anonymous', user: null });
  });

  it('About names the stage and the environment in a test build only', () => {
    appConfig.appEnv = TEST;
    const test = renderWithProviders(<AboutScreen />);
    expect(screen.getByText(tr['profile.about.stage'])).toBeOnTheScreen();
    expect(screen.getByText('1.4.2 (17) · hosted-beta')).toBeOnTheScreen();
    test.unmount();

    appConfig.appEnv = STORE;
    renderWithProviders(<AboutScreen />);
    expect(screen.queryByText(tr['profile.about.stage'])).toBeNull();
    // The version alone: "production" is a word for the team, not for a driver.
    expect(screen.getByText('1.4.2 (17)')).toBeOnTheScreen();
  });

  it.each([
    ['the profile row', ProfileScreen],
    ['the Smart Return page', SmartReturnScreen],
  ])('%s says "Beta" in a test build only', async (_name, Page) => {
    appConfig.appEnv = TEST;
    const test = renderWithProviders(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    expect(await screen.findByText(tr['smartReturn.beta'])).toBeOnTheScreen();
    test.unmount();

    appConfig.appEnv = STORE;
    renderWithProviders(
      <ToastProvider>
        <Page />
      </ToastProvider>,
    );
    expect((await screen.findAllByText(tr['smartReturn.title'])).length).toBeGreaterThan(0);
    expect(screen.queryByText(tr['smartReturn.beta'])).toBeNull();
  });

  it('a build without Smart Return says that it is not available, not "Beta"', () => {
    appConfig.appEnv = STORE;
    appConfig.features.smartReturn = false;
    renderWithProviders(
      <ToastProvider>
        <SmartReturnScreen />
      </ToastProvider>,
    );
    expect(screen.queryByText(tr['smartReturn.beta'])).toBeNull();
    expect(screen.getByText(tr['smartReturn.unavailable'])).toBeOnTheScreen();
  });
});
