import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ownershipScript = path.join(__dirname, '../../../scripts/assert-native-ownership.mjs');
const doctorScript = path.join(__dirname, '../../../scripts/run-expo-doctor.mjs');

function runOwnership(extraEnv: Record<string, string> = {}) {
  return spawnSync(process.execPath, [ownershipScript], {
    encoding: 'utf8',
    env: { ...process.env, ...extraEnv },
  });
}

/** A copy of the files the ownership check reads, with one of them changed by `mutate`. */
function copyTree(mutatedFile: string, mutate: (text: string) => string): string {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'parkio-native-'));
  const appRoot = path.join(__dirname, '../../..');
  const files = [
    'app.json',
    'eas.json',
    '.gitignore',
    'android/.gitignore',
    'android/app/build.gradle',
    'android/app/src/main/AndroidManifest.xml',
    'android/app/src/appLinks/AndroidManifest.xml',
    'android/gradlew',
    'android/gradlew.bat',
    'scripts/run-android-release.mjs',
    'plugins/withAndroidAllowBackupFalse.js',
    'plugins/withAndroidCompatibility.js',
    'plugins/withVerifiedAppLinks.js',
  ];
  for (const rel of files) {
    const dest = path.join(tmp, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(path.join(appRoot, rel), dest);
  }
  const target = path.join(tmp, mutatedFile);
  const before = fs.readFileSync(target, 'utf8');
  const after = mutate(before);
  if (after === before) throw new Error(`mutation of ${mutatedFile} changed nothing`);
  fs.writeFileSync(target, after);
  return tmp;
}

function runDoctorEval(status: string, output: string, spawnError?: string) {
  return spawnSync(process.execPath, [doctorScript], {
    encoding: 'utf8',
    env: {
      ...process.env,
      PARKIO_DOCTOR_EVAL_STATUS: status,
      PARKIO_DOCTOR_EVAL_OUTPUT: output,
      ...(spawnError ? { PARKIO_DOCTOR_EVAL_SPAWN_ERROR: spawnError } : {}),
    },
  });
}

const cngOutput = [
  'Running 21 checks on your project...',
  '20/21 checks passed. 1 checks failed. Possible issues detected:',
  '',
  '\u2716 Check for app config fields that may not be synced in a non-CNG project',
  'This project contains native project folders but also has native configuration properties in app.json, indicating it is configured to use Prebuild. When the android/ios folders are present, EAS Build will not sync the following properties: orientation, icon, scheme, userInterfaceStyle, ios, android, plugins.',
  '',
  '1 check failed, indicating possible issues with the project.',
].join('\n').replaceAll('\\u2716', '\u2716');

describe('mobile-v2 native ownership', () => {
  it('passes against the committed android tree', () => {
    const result = runOwnership();
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('[assert-native-ownership] PASS');
    expect(result.stdout).toContain('versionName=0.1.2-backnav');
  });

  // The gallery uses the system photo picker, which needs no media permission; declaring one asks
  // for the whole photo library and needs a store declaration.
  it('declares no media library permission', () => {
    const manifest = fs.readFileSync(
      path.join(__dirname, '../../../android/app/src/main/AndroidManifest.xml'),
      'utf8',
    );
    const declared = manifest
      .split('\n')
      .filter((line) => /android\.permission\.(READ_MEDIA_|READ_EXTERNAL_STORAGE|WRITE_EXTERNAL_STORAGE)/.test(line))
      .filter((line) => !line.includes('tools:node="remove"'));
    expect(declared).toEqual([]);
    const appJson = JSON.parse(fs.readFileSync(path.join(__dirname, '../../../app.json'), 'utf8'));
    expect(appJson.expo.android.blockedPermissions).toEqual(
      expect.arrayContaining([
        'android.permission.READ_MEDIA_IMAGES',
        'android.permission.READ_EXTERNAL_STORAGE',
        'android.permission.WRITE_EXTERNAL_STORAGE',
      ]),
    );
    const pickerPlugin = appJson.expo.plugins.find(
      (plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-image-picker',
    );
    expect(pickerPlugin[1].photosPermission).toBe(false);
  });

  it('fails when allowBackup is flipped on a copied tree', () => {
    const tmp = copyTree('android/app/src/main/AndroidManifest.xml', (text) =>
      text.replace('android:allowBackup="false"', 'android:allowBackup="true"'),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('allowBackup');
  });

  // The debug keystore is public: a release build signed with it can be replaced by anyone's.
  it('fails when the release build type signs with the debug key', () => {
    const tmp = copyTree('android/app/build.gradle', (text) =>
      text.replace(
        '// Never the debug key for a distributable build',
        'signingConfig signingConfigs.debug\n            // Never the debug key for a distributable build',
      ),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('release build type uses the debug signing config');
  });

  it('fails when defaultConfig names a signing config', () => {
    const tmp = copyTree('android/app/build.gradle', (text) =>
      text.replace('defaultConfig {', 'defaultConfig {\n        signingConfig signingConfigs.debug'),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('defaultConfig must not name a signing config');
  });

  it('fails when a product flavor names a signing config', () => {
    const tmp = copyTree('android/app/build.gradle', (text) =>
      text.replace(
        'buildTypes {',
        'flavorDimensions "tier"\n    productFlavors {\n        store {\n            dimension "tier"\n            signingConfig signingConfigs.debug\n        }\n    }\n    buildTypes {',
      ),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('productFlavors must not name a signing config');
  });

  it('fails when the debug-signed local verification build keeps the store application id', () => {
    const tmp = copyTree('android/app/build.gradle', (text) =>
      text.replace("applicationIdSuffix '.localverify'", ''),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('.localverify');
  });

  it('fails when a release build no longer stops without the upload key', () => {
    const tmp = copyTree('android/app/build.gradle', (text) =>
      text.replace('throw new GradleException(releaseSigningMessage)', 'logger.warn(releaseSigningMessage)'),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('signing values are missing');
  });

  it('fails when release builds package the x86 ABIs again', () => {
    const tmp = copyTree('android/app/build.gradle', (text) =>
      text.replace("ext.reactNativeArchitectures = 'armeabi-v7a,arm64-v8a'", ''),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('armeabi-v7a,arm64-v8a');
  });

  it('fails when the app claims more https paths than it can show', () => {
    const tmp = copyTree('android/app/src/appLinks/AndroidManifest.xml', (text) =>
      text.replace('<data android:pathPrefix="/spots/"/>', '<data android:pathPrefix="/"/>'),
    );
    const result = runOwnership({ PARKIO_NATIVE_APP_ROOT: tmp });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain('app link paths');
  });

  it('does not suppress Mobile-v2 doctor in CI', () => {
    const yml = fs.readFileSync(
      path.join(__dirname, '../../../../../../.github/workflows/mobile-ci.yml'),
      'utf8',
    );
    const v2 = yml.split('mobile-legacy-checks')[0];
    expect(v2).not.toMatch(/continue-on-error:\s*true/);
    expect(v2).toContain('validate:native-ownership');
    expect(fs.existsSync(path.join(__dirname, '../../../NATIVE-BUILD.md'))).toBe(true);
  });
});

describe('run-expo-doctor fail-closed replacement', () => {
  it('accepts only the identified CNG diagnostic at 20/21', () => {
    const result = runDoctorEval('1', cngOutput);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('20/21 checks passed');
    expect(result.stdout).toContain('CNG-only diagnostic replaced by native ownership');
  });

  it('fails closed on an extra doctor failure', () => {
    const extra =
      cngOutput.replace(
        '20/21 checks passed. 1 checks failed',
        '19/21 checks passed. 2 checks failed',
      ) + '\n\u2716 Check that packages match versions required by installed Expo SDK\n';
    const result = runDoctorEval('1', extra.replaceAll('\\u2716', '\u2716'));
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('blocking expo-doctor failures');
  });

  it('fails closed when the summary cannot be parsed', () => {
    const result = runDoctorEval(
      '1',
      '\u2716 Check for app config fields that may not be synced in a non-CNG project\n'.replaceAll(
        '\\u2716',
        '\u2716',
      ),
    );
    expect(result.status).toBe(1);
    expect(result.stderr + result.stdout).toContain('summary was not parsed');
  });

  it('fails closed on spawn errors and unexpected exits', () => {
    expect(runDoctorEval('1', cngOutput, 'ENOENT').status).toBe(1);
    expect(runDoctorEval('2', cngOutput).status).toBe(1);
    expect(
      runDoctorEval('1', cngOutput.replace('native project folders', 'something else')).status,
    ).toBe(1);
  });
});
