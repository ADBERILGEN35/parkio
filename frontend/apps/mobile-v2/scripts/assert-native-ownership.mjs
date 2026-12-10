#!/usr/bin/env node
/**
 * Replacement for expo-doctor CNG sync when android/ is the release source
 * of truth. See NATIVE-BUILD.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = process.env.PARKIO_NATIVE_APP_ROOT
  ? path.resolve(process.env.PARKIO_NATIVE_APP_ROOT)
  : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

function fail(message) {
  failures.push(message);
}

function read(rel) {
  const filePath = path.join(appRoot, rel);
  if (!fs.existsSync(filePath)) {
    fail(`missing ${rel}`);
    return null;
  }
  return fs.readFileSync(filePath, 'utf8');
}

const appJsonRaw = read('app.json');
const appJson = appJsonRaw ? JSON.parse(appJsonRaw) : {};
const expo = appJson.expo ?? {};
const pkg = expo.android?.package;
const scheme = expo.scheme;
const orientation = expo.orientation;

if (pkg !== 'dev.parkio.mobilev2') {
  fail(`app.json android.package must be dev.parkio.mobilev2; got ${pkg}`);
}
if (scheme !== 'parkio-v2') {
  fail(`app.json scheme must be parkio-v2; got ${scheme}`);
}
if (orientation !== 'portrait') {
  fail(`app.json orientation must be portrait; got ${orientation}`);
}

const blocked = expo.android?.blockedPermissions ?? [];
for (const perm of [
  'android.permission.RECORD_AUDIO',
  'android.permission.SYSTEM_ALERT_WINDOW',
]) {
  if (!blocked.includes(perm)) {
    fail(`app.json missing blockedPermission ${perm}`);
  }
}

for (const plugin of expo.plugins ?? []) {
  const name = Array.isArray(plugin) ? plugin[0] : plugin;
  if (typeof name === 'string' && name.startsWith('./')) {
    if (!fs.existsSync(path.join(appRoot, name))) {
      fail(`plugin file missing: ${name}`);
    }
  }
}

for (const rel of [
  'android/gradlew',
  'android/gradlew.bat',
  'android/app/build.gradle',
  'android/app/src/main/AndroidManifest.xml',
]) {
  if (!fs.existsSync(path.join(appRoot, rel))) {
    fail(`missing ${rel}`);
  }
}

const gradle = read('android/app/build.gradle') ?? '';
const idMatch = gradle.match(/applicationId\s+'([^']+)'/);
const nsMatch = gradle.match(/namespace\s+'([^']+)'/);
if (!pkg) {
  fail('app.json expo.android.package is required; native identity is derived from it');
}
if (!idMatch || idMatch[1] !== pkg) {
  fail(`gradle applicationId ${idMatch?.[1] ?? '(missing)'} != app.json package ${pkg}`);
}
if (!nsMatch || nsMatch[1] !== pkg) {
  fail(`gradle namespace ${nsMatch?.[1] ?? '(missing)'} != app.json package ${pkg}`);
}
if (idMatch && nsMatch && idMatch[1] !== nsMatch[1]) {
  fail(`gradle applicationId ${idMatch[1]} != namespace ${nsMatch[1]}`);
}

const versionName = gradle.match(/versionName\s+"([^"]+)"/)?.[1];
const versionCode = gradle.match(/versionCode\s+(\d+)/)?.[1];
if (!versionName) {
  fail('gradle versionName missing');
}
if (!versionCode) {
  fail('gradle versionCode missing');
}

/** The `{ ... }` block that follows the first match of `header` in `text`, braces included. */
function blockAfter(text, header) {
  const match = header.exec(text);
  if (!match) return null;
  const open = text.indexOf('{', match.index + match[0].length - 1);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(match.index, i + 1);
    }
  }
  return null;
}

// Release signing: the debug keystore is public (it ships in the expo package), so the release
// build type may name the debug signing config only behind the local verification switch, and
// that build must carry its own application id.
const buildTypes = blockAfter(gradle, /buildTypes\s*\{/);
const releaseType = buildTypes ? blockAfter(buildTypes, /\brelease\s*\{/) : null;
const debugSigning = /signingConfigs\.debug\b|getByName\(\s*['"]debug['"]\s*\)/;
if (!releaseType) {
  fail('gradle buildTypes.release missing');
} else {
  const localVerify = blockAfter(releaseType, /if\s*\(\s*allowDebugSignedRelease\s*\)\s*\{/);
  if (localVerify && !/applicationIdSuffix\s+['"]\.localverify['"]/.test(localVerify)) {
    fail('the debug-signed release variant must set applicationIdSuffix .localverify');
  }
  const outsideSwitch = localVerify ? releaseType.replace(localVerify, '') : releaseType;
  if (debugSigning.test(outsideSwitch)) {
    fail('release build type uses the debug signing config outside -Pparkio.allowDebugSignedRelease');
  }
}
// A signing config in defaultConfig or a product flavor would reach the release variant too.
for (const [label, header] of [['defaultConfig', /\bdefaultConfig\s*\{/], ['productFlavors', /\bproductFlavors\s*\{/]]) {
  const block = blockAfter(gradle, header);
  if (block && /\bsigningConfig\b/.test(block)) {
    fail(`${label} must not name a signing config; release signing belongs to buildTypes.release`);
  }
}
for (const name of [
  'PARKIO_RELEASE_STORE_FILE',
  'PARKIO_RELEASE_STORE_PASSWORD',
  'PARKIO_RELEASE_KEY_ALIAS',
  'PARKIO_RELEASE_KEY_PASSWORD',
  'parkio.allowDebugSignedRelease',
]) {
  if (!gradle.includes(name)) {
    fail(`gradle release signing must read ${name}`);
  }
}
if (!/throw new GradleException\(releaseSigningMessage\)/.test(gradle)) {
  fail('gradle must stop a release build whose signing values are missing');
}
const androidIgnore = read('android/.gitignore') ?? '';
if (!/^\*\.jks$/m.test(androidIgnore) || !/^\*\.keystore$/m.test(androidIgnore)) {
  fail('android/.gitignore must ignore *.jks and *.keystore (release keys stay outside the repository)');
}

// Distributed release builds ship the ARM ABIs only.
if (!/ext\.reactNativeArchitectures\s*=\s*'armeabi-v7a,arm64-v8a'/.test(gradle)) {
  fail('gradle must limit release builds to armeabi-v7a,arm64-v8a');
}

// Verified app links: exactly the pages the app shows, and only when the host is given.
if (gradle.includes('src/appLinks/AndroidManifest.xml')) {
  const appLinks = read('android/app/src/appLinks/AndroidManifest.xml') ?? '';
  const paths = [...appLinks.matchAll(/android:(path|pathPrefix|pathPattern)="([^"]+)"/g)]
    .map((m) => `${m[1]}=${m[2]}`)
    .sort();
  const expected = ['path=/reset-password', 'path=/verify-email', 'pathPrefix=/spots/'];
  if (JSON.stringify(paths) !== JSON.stringify(expected)) {
    fail(`app link paths must be ${expected.join(', ')}; got ${paths.join(', ') || '(none)'}`);
  }
  if (!appLinks.includes('android:autoVerify="true"') || !appLinks.includes('${parkioAppLinkHost}')) {
    fail('app link intent filter must be autoVerify on the parkioAppLinkHost placeholder');
  }
}

const manifest = read('android/app/src/main/AndroidManifest.xml') ?? '';
const allowBackup = manifest.match(/android:allowBackup="([^"]+)"/);
if (!allowBackup || allowBackup[1] !== 'false') {
  fail(`manifest allowBackup must be false to match the retained backup plugin; got ${allowBackup?.[1] ?? '(missing)'}`);
}
if (!scheme || !manifest.includes(`android:scheme="${scheme}"`)) {
  fail(`manifest scheme must match app.json scheme ${scheme}`);
}
if (orientation === 'portrait' && !manifest.includes('android:screenOrientation="portrait"')) {
  fail('manifest orientation must match app.json portrait');
}
if (orientation !== 'portrait') {
  fail(`app.json orientation must stay portrait for the committed release activity; got ${orientation}`);
}
if (!manifest.includes('android.permission.RECORD_AUDIO') || !manifest.includes('tools:node="remove"')) {
  fail('RECORD_AUDIO must be present with tools:node=remove');
}
if (!manifest.includes('android.permission.SYSTEM_ALERT_WINDOW')) {
  fail('SYSTEM_ALERT_WINDOW must be present with tools:node=remove');
}

const recordAudioLine = manifest.split(/\r?\n/).find((line) => line.includes('RECORD_AUDIO'));
const alertLine = manifest.split(/\r?\n/).find((line) => line.includes('SYSTEM_ALERT_WINDOW'));
if (!recordAudioLine || !recordAudioLine.includes('tools:node="remove"')) {
  fail('RECORD_AUDIO must be tools:node=remove');
}
if (!alertLine || !alertLine.includes('tools:node="remove"')) {
  fail('SYSTEM_ALERT_WINDOW must be tools:node=remove');
}

const releaseScript = read('scripts/run-android-release.mjs') ?? '';
if (!releaseScript.includes("path.join(appRoot, 'android')")) {
  fail('run-android-release.mjs must target android/');
}
if (!releaseScript.includes('gradlew')) {
  fail('run-android-release.mjs must invoke gradlew');
}

const easRaw = read('eas.json');
const eas = easRaw ? JSON.parse(easRaw) : {};
const previewCmd = eas.build?.preview?.android?.gradleCommand;
const betaCmd = eas.build?.['hosted-beta']?.android?.gradleCommand;
const prodCmd = eas.build?.production?.android?.gradleCommand;
if (previewCmd !== ':app:assembleRelease') {
  fail(`eas preview gradleCommand must be :app:assembleRelease; got ${previewCmd}`);
}
if (betaCmd !== ':app:assembleRelease') {
  fail(`eas hosted-beta gradleCommand must be :app:assembleRelease; got ${betaCmd}`);
}
if (prodCmd !== ':app:bundleRelease') {
  fail(`eas production gradleCommand must be :app:bundleRelease; got ${prodCmd}`);
}

const gitignore = read('.gitignore') ?? '';
for (const rawLine of gitignore.split(/\r?\n/)) {
  const line = rawLine.trim();
  if (!line || line.startsWith('#')) {
    continue;
  }
  if (/(^|\/)android\/?$/.test(line.replace(/^\//, ''))) {
    fail('.gitignore ignores android/');
  }
}

if (failures.length) {
  console.error('[assert-native-ownership] FAILED');
  for (const item of failures) {
    console.error(`  - ${item}`);
  }
  process.exit(1);
}

console.log('[assert-native-ownership] PASS');
console.log(`  applicationId=${idMatch[1]} scheme=parkio-v2 allowBackup=false`);
console.log(
  `  store versionCode=${versionCode} versionName=${versionName} (android-owned; app.json version=${expo.version})`,
);
console.log('  EAS preview/hosted-beta=:app:assembleRelease production=:app:bundleRelease');
