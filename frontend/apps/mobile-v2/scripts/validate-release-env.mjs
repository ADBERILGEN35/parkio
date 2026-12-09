#!/usr/bin/env node
/**
 * Fails fast when the EXPO_PUBLIC_* values a build will inline do not fit its profile.
 * Must run before Gradle/Expo JS bundle embedding so a release cannot ship without an API base
 * URL (the env.ts startup crash), with another profile's app environment or a cleartext API left in
 * the shell, or with a feature flag that src/config/env.ts would silently read as unset.
 * It only checks: it never changes the values a build uses. The names follow env.ts's schema
 * (src/config/__tests__/validateReleaseEnv.test.ts keeps the two lists equal).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(__dirname, '..');

const REQUIRED = ['EXPO_PUBLIC_APP_ENV', 'EXPO_PUBLIC_API_BASE_URL'];
const FLAGS = [
  'EXPO_PUBLIC_SMART_RETURN_ENABLED',
  'EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED',
  'EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED',
  'EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED',
];
const ALLOWED_ENVS = new Set(['development', 'hosted-beta', 'production']);

/**
 * The API URL for a message: origin and path as the URL parser reads them, so a build log never
 * shows user-info, a query or a fragment (any of them may hold a credential). A value whose path
 * still holds an "@" (a password with a "/" can make the parser read part of it as host and path)
 * is not printed at all.
 */
function printableUrl(url) {
  const shown = `${url.origin}${url.pathname}`;
  return shown.includes('@') ? '(not printed: it holds an "@" outside user-info)' : shown;
}

function fail(message) {
  console.error(`[validate-release-env] ${message}`);
  process.exit(1);
}

function loadEasProfile(profileName) {
  const easPath = path.join(appRoot, 'eas.json');
  if (!fs.existsSync(easPath)) {
    return null;
  }
  const eas = JSON.parse(fs.readFileSync(easPath, 'utf8'));
  return eas?.build?.[profileName]?.env ?? null;
}

function loadDotEnvFile(filePath) {
  if (!fs.existsSync(filePath)) {
    return;
  }
  const text = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) {
      continue;
    }
    const eq = line.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = value;
    }
  }
}

function applyEnv(envMap) {
  if (!envMap) {
    return;
  }
  for (const [key, value] of Object.entries(envMap)) {
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = String(value);
    }
  }
}

const profile = process.argv[2] ?? 'hosted-beta';

const easEnv = loadEasProfile(profile);
// The app environment the profile is committed with (eas.json), or the profile's own name.
const expectedAppEnv = easEnv?.EXPO_PUBLIC_APP_ENV ?? (ALLOWED_ENVS.has(profile) ? profile : null);

// Precedence: existing process env > .env.<profile> > eas.json profile env
loadDotEnvFile(path.join(appRoot, `.env.${profile}`));
applyEnv(easEnv);

for (const key of REQUIRED) {
  const value = process.env[key]?.trim();
  if (!value) {
    fail(
      `${key} is required for release profile "${profile}". Set it in eas.json, the environment, or .env.${profile}.`,
    );
  }
}

if (!ALLOWED_ENVS.has(process.env.EXPO_PUBLIC_APP_ENV)) {
  fail(
    `EXPO_PUBLIC_APP_ENV must be one of ${[...ALLOWED_ENVS].join(', ')}; got "${process.env.EXPO_PUBLIC_APP_ENV}".`,
  );
}

if (!expectedAppEnv) {
  fail(`Unknown build profile "${profile}": it is not in eas.json and is not an app environment.`);
}

// A value left in the shell wins over the profile, so a "hosted-beta" build could carry development.
if (process.env.EXPO_PUBLIC_APP_ENV !== expectedAppEnv) {
  fail(
    `EXPO_PUBLIC_APP_ENV is "${process.env.EXPO_PUBLIC_APP_ENV}" but profile "${profile}" builds "${expectedAppEnv}". Unset the override or build the matching profile.`,
  );
}

let apiUrl;
try {
  apiUrl = new URL(process.env.EXPO_PUBLIC_API_BASE_URL);
} catch {
  // No part of a value that does not parse is printed: it may hold a credential.
  fail('EXPO_PUBLIC_API_BASE_URL must be a valid URL; the value set is not one (not printed).');
}
const shownApiUrl = printableUrl(apiUrl);
const quotedApiUrl = shownApiUrl.startsWith('(') ? shownApiUrl : `"${shownApiUrl}"`;

// Release builds allow no cleartext traffic: an http API would fail every request.
// The one exception is a local end-to-end build (a manifest overlay that allows cleartext, an API on
// the emulator's host loopback). It must be asked for by name, never applies to production and never
// to a host other than the emulator's or this machine's loopback.
const CLEARTEXT_OPT_IN = 'PARKIO_ALLOW_CLEARTEXT_API';
const LOCAL_API_HOSTS = new Set(['10.0.2.2', '10.0.3.2', 'localhost', '127.0.0.1']);
if (process.env.EXPO_PUBLIC_APP_ENV !== 'development' && apiUrl.protocol !== 'https:') {
  const optedIn = process.env[CLEARTEXT_OPT_IN] === '1';
  if (!optedIn) {
    fail(
      `EXPO_PUBLIC_API_BASE_URL must use https outside development; got ${quotedApiUrl}. ` +
        `A local end-to-end build against the emulator's host may set ${CLEARTEXT_OPT_IN}=1.`,
    );
  }
  if (profile === 'production' || process.env.EXPO_PUBLIC_APP_ENV === 'production') {
    fail(`${CLEARTEXT_OPT_IN} is never honoured for a production build.`);
  }
  if (apiUrl.protocol !== 'http:' || !LOCAL_API_HOSTS.has(apiUrl.hostname)) {
    fail(
      `${CLEARTEXT_OPT_IN} only allows http to ${[...LOCAL_API_HOSTS].join(', ')}; got ${quotedApiUrl}.`,
    );
  }
  console.warn(
    [
      '',
      '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
      `!!! [validate-release-env] ${CLEARTEXT_OPT_IN}=1: this release build talks cleartext`,
      `!!! HTTP to ${apiUrl.host}. Local end-to-end testing only: never distribute it.`,
      '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
      '',
    ].join('\n'),
  );
}

// env.ts reads anything but exactly "true" / "false" as unset, so a typo would switch a feature
// to its default without a word: a release names each flag it sets exactly.
for (const key of FLAGS) {
  const value = process.env[key];
  if (value !== undefined && value !== '' && value !== 'true' && value !== 'false') {
    fail(`${key} must be "true" or "false" (or unset); got "${value}".`);
  }
}

// Export applied env for parent scripts (print non-secret values only).
console.log(
  // Without user-info: a URL such as http://user:pw@host must not print its credentials.
  `[validate-release-env] profile=${profile} APP_ENV=${process.env.EXPO_PUBLIC_APP_ENV} API_BASE_URL=${shownApiUrl}`,
);
