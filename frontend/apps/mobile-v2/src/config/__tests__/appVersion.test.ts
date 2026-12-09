import fs from 'node:fs';
import path from 'node:path';
import { installedAppVersion } from '../appVersion';

const mockApplication: { nativeApplicationVersion: string | null; nativeBuildVersion: string | null } = {
  nativeApplicationVersion: null,
  nativeBuildVersion: null,
};

jest.mock('expo-application', () => ({
  get nativeApplicationVersion() {
    return mockApplication.nativeApplicationVersion;
  },
  get nativeBuildVersion() {
    return mockApplication.nativeBuildVersion;
  },
}));

jest.mock('expo-constants', () => ({
  __esModule: true,
  default: { expoConfig: { version: '0.1.0' } },
}));

/** About and analytics name the installed build, not the `app.json` version. */
describe('installed app version', () => {
  it('reads the version and build of the installed native app', () => {
    mockApplication.nativeApplicationVersion = '0.1.2-backnav';
    mockApplication.nativeBuildVersion = '3';

    expect(installedAppVersion()).toEqual({ version: '0.1.2-backnav', build: '3' });
  });

  it('falls back to the app config only where the platform has no native version', () => {
    mockApplication.nativeApplicationVersion = null;
    mockApplication.nativeBuildVersion = null;

    expect(installedAppVersion()).toEqual({ version: '0.1.0', build: null });
  });

  // The native module must be linked into the app, not borrowed from another package's
  // dependencies: autolinking only guarantees what the app itself declares.
  it('is declared by the app and resolvable', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../../../package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> };

    expect(pkg.dependencies['expo-application']).toBeDefined();
    expect(() => jest.requireActual('expo-application/package.json')).not.toThrow();
  });
});
