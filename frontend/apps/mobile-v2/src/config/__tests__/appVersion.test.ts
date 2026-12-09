import { installedAppVersion } from '../appVersion';

const mockNativeApplication = jest.fn();

jest.mock('expo', () => ({
  requireOptionalNativeModule: (name: string) =>
    name === 'ExpoApplication' ? mockNativeApplication() : null,
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '0.1.0' } },
}));

/** About and analytics name the installed build, not the `app.json` version. */
describe('installed app version', () => {
  it('reads the version and build of the installed native app', () => {
    mockNativeApplication.mockReturnValue({
      nativeApplicationVersion: '0.1.2-backnav',
      nativeBuildVersion: '3',
    });

    expect(installedAppVersion()).toEqual({ version: '0.1.2-backnav', build: '3' });
  });

  it('falls back to the app config where no native app module exists', () => {
    mockNativeApplication.mockReturnValue(null);

    expect(installedAppVersion()).toEqual({ version: '0.1.0', build: null });
  });
});
