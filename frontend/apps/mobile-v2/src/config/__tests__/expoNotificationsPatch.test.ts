import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

/**
 * expo-notifications 56 rejects `setAutoServerRegistrationEnabledAsync(false)` on iOS: it passes
 * null to the native `setRegistrationInfoAsync`, which declares a non-optional `String`, and
 * expo-modules-core refuses to cast null to it. The MAUTH-12 device release turns the automatic
 * registration off with that call. pnpm patches the package with the upstream fix,
 * expo/expo#54431 (shipped in 59.0.0): frontend/patches/expo-notifications@56.0.26.patch.
 */
const fromApp = createRequire(path.join(__dirname, '../../../package.json'));
const packageDir = path.dirname(fromApp.resolve('expo-notifications/package.json'));
const iosModule = fs.readFileSync(
  path.join(packageDir, 'ios/ExpoNotifications/ServerRegistration/ServerRegistrationModule.swift'),
  'utf8',
);
const androidInfo = fs.readFileSync(
  path.join(packageDir, 'android/src/main/java/expo/modules/notifications/serverregistration/RegistrationInfo.kt'),
  'utf8',
);

/** The argument type the installed iOS module declares for `setRegistrationInfoAsync`. */
function iosRegistrationInfoType(): string {
  const declared = /AsyncFunction\("setRegistrationInfoAsync"\) \{ \(registrationInfo: (String\??)\) in/.exec(iosModule);
  if (!declared) throw new Error('setRegistrationInfoAsync not found in the iOS module');
  return declared[1];
}

const mockSetRegistrationInfoAsync = jest.fn();

// The native module as iOS presents it: expo-modules-core casts each argument to the declared Swift
// type, and a non-optional `String` refuses anything but a string (ArgumentCastException).
jest.mock('expo-notifications/build/ServerRegistrationModule', () => ({
  __esModule: true,
  default: { setRegistrationInfoAsync: (...args: unknown[]) => mockSetRegistrationInfoAsync(...args) },
}));

describe('expo-notifications as the app installs it', () => {
  beforeEach(() => {
    const optional = iosRegistrationInfoType() === 'String?';
    mockSetRegistrationInfoAsync.mockReset();
    mockSetRegistrationInfoAsync.mockImplementation(async (info: unknown) => {
      if (typeof info === 'string' || (optional && (info === null || info === undefined))) return undefined;
      throw new Error(`ArgumentCastException: Cannot cast '${String(info)}' to 'String'`);
    });
  });

  it('is 56.0.26 with the upstream fix: iOS takes null and deletes the stored registration', () => {
    expect(JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')).version).toBe('56.0.26');
    expect(iosRegistrationInfoType()).toBe('String?');
    expect(iosModule).toContain('try deleteItemWithQuery(registrationSearchQuery())');
    expect(androidInfo).toContain('Os.remove(file.path)');
  });

  it('turns the automatic server registration off against the iOS native module', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const { setAutoServerRegistrationEnabledAsync } = jest.requireActual<
      typeof import('expo-notifications/build/DevicePushTokenAutoRegistration.fx')
    >('expo-notifications/build/DevicePushTokenAutoRegistration.fx');

    await expect(setAutoServerRegistrationEnabledAsync(false)).resolves.toBeUndefined();
    expect(mockSetRegistrationInfoAsync).toHaveBeenCalledWith(null);
    warn.mockRestore();
  });
});
