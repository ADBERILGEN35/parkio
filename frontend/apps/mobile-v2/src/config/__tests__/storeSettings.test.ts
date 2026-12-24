import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { inflateSync } from 'node:zlib';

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

interface Linked {
  modules: { projects?: { name: string; sourceDir: string; publication?: object }[] }[];
  configuration?: { buildFromSource?: string[] };
}

/** The Android libraries as `android/settings.gradle` gets them from Expo. */
function linkedLibraries(): Linked {
  const expo = path.dirname(require.resolve('expo/package.json', { paths: [appRoot] }));
  const cli = require.resolve('expo-modules-autolinking/bin/expo-modules-autolinking.js', { paths: [expo] });
  const result = spawnSync(process.execPath, [cli, 'resolve', '--platform', 'android', '--json'], {
    cwd: appRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`expo-modules-autolinking failed: ${result.stderr}`);
  return JSON.parse(result.stdout) as Linked;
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
    expect(read('android/gradle.properties').split(/\r?\n/)).toContain(`${key}=false`);
  });

  // Expo links most of its libraries ready-made, and those were built without our settings. One
  // that reads a setting of ours has to be compiled here: `buildFromSource` in package.json.
  it('reach every library that reads one of them', () => {
    const keys = [...read('android/gradle.properties').matchAll(/^([\w.-]+)=/gm)].map(([, key]) => key);
    const { modules, configuration } = linkedLibraries();
    const compiledHere = (configuration?.buildFromSource ?? []).map((name) => new RegExp(`^(?:${name})$`));
    const readers = modules
      .flatMap(({ projects }) => projects ?? [])
      .flatMap(({ name, sourceDir, publication }) => {
        const build = fs.readFileSync(path.join(sourceDir, 'build.gradle'), 'utf8');
        const readyMade = publication !== undefined && !compiledHere.some((wanted) => wanted.test(name));
        return keys.filter((key) => build.includes(key)).map((key) => ({ name, key, readyMade }));
      });

    expect(readers.map(({ key }) => key)).toContain('expo.camera.barcode-scanner-enabled');
    expect(readers.filter(({ readyMade }) => readyMade)).toEqual([]);
  }, 60_000);
});

describe('launcher icon', () => {
  const RES = 'android/app/src/main/res';
  const DENSITIES = { mdpi: 108, hdpi: 162, xhdpi: 216, xxhdpi: 324, xxxhdpi: 432 };

  /** Width, height and whether it has transparency, from the header of a PNG file. */
  function pngHeader(file: string) {
    const bytes = fs.readFileSync(path.join(appRoot, file));
    expect(bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20), alpha: bytes[25] === 6 };
  }

  /** The rows of a PNG file, each after the number of its filter. */
  function pngRows(file: string): Buffer {
    const bytes = fs.readFileSync(path.join(appRoot, file));
    const data: Buffer[] = [];
    for (let at = 8; at < bytes.length; at += 12 + bytes.readUInt32BE(at)) {
      if (bytes.toString('latin1', at + 4, at + 8) === 'IDAT') {
        data.push(bytes.subarray(at + 8, at + 8 + bytes.readUInt32BE(at)));
      }
    }
    return inflateSync(Buffer.concat(data));
  }

  /** Colour of the top left corner of a PNG file: no filter changes the first pixel of the first row. */
  const cornerColour = (file: string) => `#${pngRows(file).toString('hex', 1, 4).toUpperCase()}`;

  /** What the filter of a PNG row took off a byte, from its neighbours to the left, above and between. */
  function takenOff(filter: number, left: number, up: number, corner: number): number {
    if (filter === 0) return 0;
    if (filter === 1) return left;
    if (filter === 2) return up;
    if (filter === 3) return (left + up) >> 1;
    const toLeft = Math.abs(up - corner);
    const toUp = Math.abs(left - corner);
    const toCorner = Math.abs(left + up - 2 * corner);
    if (toLeft <= toUp && toLeft <= toCorner) return left;
    return toUp <= toCorner ? up : corner;
  }

  /** How far a drawing with transparency reaches from its middle, in dp of the 108 that a launcher layer has. */
  function reachDp(file: string): number {
    const { width, height, alpha } = pngHeader(file);
    expect(alpha).toBe(true);
    const rows = pngRows(file);
    const stride = width * 4;
    let above = Buffer.alloc(stride);
    let farthest = 0;
    for (let y = 0; y < height; y += 1) {
      const start = y * (stride + 1);
      const row = Buffer.from(rows.subarray(start + 1, start + 1 + stride));
      // Only the transparency of each pixel: no filter mixes it with the colours.
      for (let at = 3; at < stride; at += 4) {
        const first = at === 3;
        row[at] += takenOff(rows[start], first ? 0 : row[at - 4], above[at], first ? 0 : above[at - 4]);
        if (row[at] > 127) {
          const x = (at - 3) / 4;
          farthest = Math.max(farthest, Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2));
        }
      }
      above = row;
    }
    return (farthest / width) * 108;
  }

  // The launcher draws the picture on a colour. On the blue of the letter itself the P was hardly
  // to be seen (1.48:1); the ground of the store icon gives it 3.30:1.
  it('stands on the ground of the store icon, in the recipe and in the committed project', () => {
    const { icon, android } = JSON.parse(read('app.json')).expo as {
      icon: string;
      android: { adaptiveIcon: { backgroundColor: string } };
    };
    const ground = cornerColour(icon);

    expect(android.adaptiveIcon.backgroundColor).toBe(ground);
    expect(read(`${RES}/values/colors.xml`)).toContain(`<color name="iconBackground">${ground}</color>`);
  });

  // Android 13 colours the icons of a themed home screen itself. Without a single-colour layer
  // the phone keeps the full-colour icon, the only one among the others.
  it('has a single-colour layer, in the recipe and in the committed project', () => {
    const { adaptiveIcon } = JSON.parse(read('app.json')).expo.android as {
      adaptiveIcon: { monochromeImage?: string };
    };

    expect(adaptiveIcon.monochromeImage).toBeTruthy();
    expect(pngHeader(adaptiveIcon.monochromeImage!)).toEqual({ width: 1024, height: 1024, alpha: true });
    for (const name of ['ic_launcher', 'ic_launcher_round']) {
      expect(read(`${RES}/mipmap-anydpi-v26/${name}.xml`)).toContain(
        '<monochrome android:drawable="@mipmap/ic_launcher_monochrome"/>',
      );
    }
    for (const [density, size] of Object.entries(DENSITIES)) {
      expect(pngHeader(`${RES}/mipmap-${density}/ic_launcher_monochrome.webp`)).toEqual({
        width: size,
        height: size,
        alpha: true,
      });
    }
  });

  // Whatever its shape, a launcher shows the inner 66 dp. A round one cut two corners off the letter.
  it.each(['foreground', 'monochrome'])('keeps the %s inside the circle that every launcher shows', (layer) => {
    const { adaptiveIcon } = JSON.parse(read('app.json')).expo.android as {
      adaptiveIcon: Record<string, string>;
    };
    const drawings = [
      adaptiveIcon[`${layer}Image`],
      ...Object.keys(DENSITIES).map((density) => `${RES}/mipmap-${density}/ic_launcher_${layer}.webp`),
    ];

    expect(drawings.filter((file) => reachDp(file) > 33)).toEqual([]);
  });
});
