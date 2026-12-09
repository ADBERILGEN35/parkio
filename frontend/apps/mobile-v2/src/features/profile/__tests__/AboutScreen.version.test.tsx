import { screen } from '@testing-library/react-native';
import { renderWithProviders } from '@/test/renderWithProviders';
import AboutScreen from '../../../../app/(main)/profile/about';

jest.mock('expo-application', () => ({
  nativeApplicationVersion: '0.1.2-backnav',
  nativeBuildVersion: '3',
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '0.1.0' } },
}));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => true }),
}));

/** About names the installed build, so a tester's report can be matched to it. */
describe('About screen', () => {
  it('shows the installed version and build, not the app.json version', () => {
    renderWithProviders(<AboutScreen />);

    expect(screen.getByText(/0\.1\.2-backnav \(3\)/)).toBeTruthy();
    expect(screen.queryByText(/0\.1\.0/)).toBeNull();
  });

  it('writes the credits in the app language and the current year', () => {
    renderWithProviders(<AboutScreen />);

    expect(
      screen.getByText(`© ${new Date().getFullYear()} Parkio · Harita verisi: OpenStreetMap katkıda bulunanlar`),
    ).toBeTruthy();
  });
});
