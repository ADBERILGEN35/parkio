import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const appRoot = path.join(__dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(appRoot, file), 'utf8');

interface Evaluated {
  ios: { infoPlist: Record<string, unknown> };
  _internal: {
    modResults: {
      android: {
        manifest: { manifest: { 'uses-permission': { $: Record<string, string> }[] } };
        gradleProperties: { type: string; key?: string; value?: string }[];
      };
    };
  };
}

/** `app.json` after every config plugin, as `expo prebuild` would use it. Reads only, writes nothing. */
function evaluatedSettings(): Evaluated {
  const cli = require.resolve('expo/bin/cli', { paths: [appRoot] });
  const result = spawnSync(process.execPath, [cli, 'config', '--type', 'introspect', '--json'], {
    cwd: appRoot,
    encoding: 'utf8',
    env: { ...process.env, CI: '1', EXPO_OFFLINE: '1', EXPO_NO_TELEMETRY: '1' },
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`expo config failed: ${result.stderr}`);
  return JSON.parse(result.stdout) as Evaluated;
}

let settings: Evaluated;
beforeAll(() => {
  settings = evaluatedSettings();
}, 120_000);

describe('iPhone settings', () => {
  // Apple refuses an upload whose code can reach one of these and whose settings do not say why
  // (ITMS-90683), also when the app never asks: the libraries in it can.
  const PURPOSES = [
    'NSCameraUsageDescription',
    'NSFaceIDUsageDescription',
    'NSLocationAlwaysAndWhenInUseUsageDescription',
    'NSLocationAlwaysUsageDescription',
    'NSLocationWhenInUseUsageDescription',
    'NSMicrophoneUsageDescription',
    'NSMotionUsageDescription',
    'NSPhotoLibraryUsageDescription',
  ];

  it('say in our own words what each protected function is for', () => {
    const plist = settings.ios.infoPlist;
    const purposes = Object.keys(plist).filter((key) => /^NS\w+UsageDescription$/.test(key));

    expect(purposes.sort()).toEqual(PURPOSES);
    // "Allow $(PRODUCT_NAME) to access your …" is the text a plugin puts in when it is given none.
    expect(purposes.filter((key) => /PRODUCT_NAME/.test(String(plist[key])))).toEqual([]);
  });

  it('say it in Turkish and in English', () => {
    const { locales } = JSON.parse(read('app.json')).expo as { locales: Record<string, string> };
    expect(Object.keys(locales).sort()).toEqual(['en', 'tr']);
    const english = JSON.parse(read(locales.en)).ios as Record<string, string>;
    const turkish = JSON.parse(read(locales.tr)).ios as Record<string, string>;

    // The language files win over the settings, so the English one must say the same.
    expect(english).toEqual(Object.fromEntries(PURPOSES.map((key) => [key, settings.ios.infoPlist[key]])));
    expect(Object.keys(turkish).sort()).toEqual(PURPOSES);
    expect(PURPOSES.filter((key) => turkish[key] === english[key])).toEqual([]);
    // They are written into `"key" = "text";` lines as they are.
    expect(Object.values({ ...english, ...turkish }).filter((text) => /["\\\n]/.test(text))).toEqual([]);
  });

  it('answer the question about encryption that every upload asks', () => {
    expect(settings.ios.infoPlist.ITSAppUsesNonExemptEncryption).toBe(false);
  });
});

describe('Android settings', () => {
  // The gallery is the system's photo picker: the purpose text for the iPhone must not bring a
  // permission for the whole photo library, or the store declaration for it, to Android.
  it('ask for the camera, the position and nothing about photos, sound or motion', () => {
    const permissions = settings._internal.modResults.android.manifest.manifest['uses-permission'];
    const asked = permissions
      .filter(({ $ }) => $['tools:node'] !== 'remove')
      .map(({ $ }) => $['android:name'].replace('android.permission.', ''));

    expect(asked.sort()).toEqual([
      'ACCESS_COARSE_LOCATION',
      'ACCESS_FINE_LOCATION',
      'CAMERA',
      'INTERNET',
      'VIBRATE',
    ]);
  });

  // Nothing in the app reads a code; the scanner is 4.9 MB of every phone's copy.
  it('leave the barcode scanner of the camera library out, in the recipe and in the committed project', () => {
    const key = 'expo.camera.barcode-scanner-enabled';
    const evaluated = settings._internal.modResults.android.gradleProperties.find((item) => item.key === key);

    expect(evaluated?.value).toBe('false');
    expect(read('android/gradle.properties')).toMatch(new RegExp(`^${key.replace(/\./g, '\\.')}=false\\r?$`, 'm'));
  });
});
