#!/usr/bin/env node
/**
 * Release flag parity (#679): each mobile build profile in `frontend/apps/mobile-v2/eas.json`
 * enables the same features as the web build of the same environment, and
 * `docs/operations/mobile-release-policy.md` lists them. Prints every difference and exits
 * non-zero when there is one. Only Node built-ins; nothing is built or published.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

export const EAS_FILE = 'frontend/apps/mobile-v2/eas.json';
export const POLICY_FILE = 'docs/operations/mobile-release-policy.md';

/**
 * The web build of each environment, as the release policy's flag table lists them. `api` is the one
 * API of an environment that mobile builds mirror, at its two addresses: mobile calls the API host,
 * the web build calls it on the web host (D-F4, docs/operations/web-same-origin-api.md).
 */
export const WEB_ENVIRONMENTS = [
  { environment: 'development', web: 'frontend/apps/web/.env.example' },
  {
    environment: 'hosted-beta',
    web: 'docker/web-hosted-beta.release-bake.env',
    api: { apiHost: 'https://api.parkio.dev/api/v1', webHost: 'https://app.parkio.dev/api/v1' },
  },
  { environment: 'invite-production', web: 'docker/.env.invite-production.example' },
];

/**
 * Which web build each mobile build profile mirrors: the one serving the same backend today
 * (orchestrator decision applying the owner's "align with web", #679 review).
 * - `production` targets `api.parkio.dev`, which runs the hosted-beta compose set today, so it
 *   mirrors hosted-beta. When invite-production replaces hosted-beta there, move `production` to
 *   `invite-production` here, in `eas.json` and in the release policy, before the next build.
 * - The local development API differs by host only (the Android emulator reaches the machine's
 *   `localhost` as `10.0.2.2`), so it is not compared.
 */
export const PROFILES = [
  { profile: 'development', environment: 'development', appEnv: 'development', compareApi: false },
  { profile: 'preview', environment: 'hosted-beta', appEnv: 'hosted-beta', compareApi: true },
  { profile: 'hosted-beta', environment: 'hosted-beta', appEnv: 'hosted-beta', compareApi: true },
  { profile: 'production', environment: 'hosted-beta', appEnv: 'production', compareApi: true },
];

/** Committed mobile env templates; a local copy overrides `eas.json` in run-android-release.mjs. */
export const ENV_EXAMPLES = [
  { file: 'frontend/apps/mobile-v2/.env.example', environment: 'development', appEnv: 'development', compareApi: false },
  {
    file: 'frontend/apps/mobile-v2/.env.hosted-beta.example',
    environment: 'hosted-beta',
    appEnv: 'hosted-beta',
    compareApi: true,
  },
];

/** The web and mobile build flags that turn on the same feature. */
export const FEATURE_FLAGS = [
  { feature: 'Smart Return', web: 'VITE_SMART_RETURN_ENABLED', mobile: 'EXPO_PUBLIC_SMART_RETURN_ENABLED' },
  {
    feature: 'Municipal parking discovery',
    web: 'VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED',
    mobile: 'EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED',
  },
  {
    feature: 'Smart Parking Assistant',
    web: 'VITE_SMART_PARKING_ASSISTANT_ENABLED',
    mobile: 'EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED',
  },
  { feature: 'Public Explore', web: 'VITE_PUBLIC_EXPLORE_ENABLED', mobile: 'EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED' },
];

/** `KEY=VALUE` lines of a dotenv file; comments, blank lines and surrounding quotes are dropped. */
export function parseEnvFile(text) {
  const values = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const separator = line.indexOf('=');
    if (separator <= 0) continue;
    let value = line.slice(separator + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0])) {
      value = value.slice(1, -1);
    }
    values[line.slice(0, separator).trim()] = value;
  }
  return values;
}

function readRepositoryFile(path) {
  return readFileSync(resolve(repositoryRoot, path), 'utf8');
}

/** Reads the sources the check compares from the repository. */
export function loadReleaseFlagSources() {
  const webEnvs = {};
  for (const environment of WEB_ENVIRONMENTS) {
    webEnvs[environment.environment] = parseEnvFile(readRepositoryFile(environment.web));
  }
  const envExamples = {};
  for (const example of ENV_EXAMPLES) {
    envExamples[example.file] = parseEnvFile(readRepositoryFile(example.file));
  }
  return {
    webEnvs,
    envExamples,
    easProfiles: JSON.parse(readRepositoryFile(EAS_FILE)).build ?? {},
    policyDoc: readRepositoryFile(POLICY_FILE),
  };
}

const show = (value) => (value === undefined ? '(unset)' : value);
const onOff = (value) => (value === 'true' ? 'on' : value === 'false' ? 'off' : undefined);

/** Rows of the policy's flag table, keyed by web flag, as { environment: 'on' | 'off' }. */
function policyTable(policyDoc) {
  const lines = policyDoc.split(/\r?\n/).map((line) => line.trim());
  const headerIndex = lines.findIndex(
    (line) => line.startsWith('|') && /\|\s*Web flag\s*\|/.test(line) && /\|\s*Mobile flag\s*\|/.test(line),
  );
  if (headerIndex < 0) return null;
  const cells = (line) =>
    line
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((cell) => cell.trim());
  const header = cells(lines[headerIndex]);
  const rows = new Map();
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.startsWith('|')) break;
    const row = cells(line);
    const webFlag = (row[header.indexOf('Web flag')] ?? '').replace(/`/g, '');
    const values = {};
    for (const environment of WEB_ENVIRONMENTS) {
      values[environment.environment] = row[header.indexOf(environment.environment)];
    }
    rows.set(webFlag, values);
  }
  return rows;
}

/** The policy's profile table, as { profile: environment } from its "Mirrors web build" column. */
function policyProfileTable(policyDoc) {
  const lines = policyDoc.split(/\r?\n/).map((line) => line.trim());
  const headerIndex = lines.findIndex(
    (line) => line.startsWith('|') && /\|\s*Mobile build profile\s*\|/.test(line) && /\|\s*Mirrors web build\s*\|/.test(line),
  );
  if (headerIndex < 0) return null;
  const mapping = {};
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.startsWith('|')) break;
    const [profiles = '', mirrors = ''] = line.replace(/^\|/, '').split('|').map((cell) => cell.trim());
    const environment = mirrors.split(':')[0]?.trim();
    for (const match of profiles.matchAll(/`([^`]+)`/g)) mapping[match[1]] = environment;
  }
  return mapping;
}

/** Every difference between a mobile flag source and the web build it mirrors. */
function compareWithWeb(drift, label, mobile, target, webEnvs) {
  const environment = WEB_ENVIRONMENTS.find((entry) => entry.environment === target.environment);
  const web = webEnvs[target.environment] ?? {};
  if (mobile.EXPO_PUBLIC_APP_ENV !== target.appEnv) {
    drift.push(`${label}: EXPO_PUBLIC_APP_ENV=${show(mobile.EXPO_PUBLIC_APP_ENV)}, expected ${target.appEnv}`);
  }
  if (target.compareApi && mobile.EXPO_PUBLIC_API_BASE_URL !== environment.api.apiHost) {
    drift.push(
      `${label}: EXPO_PUBLIC_API_BASE_URL=${show(mobile.EXPO_PUBLIC_API_BASE_URL)}, but the ${target.environment} API host is ${environment.api.apiHost}`,
    );
  }
  for (const flag of FEATURE_FLAGS) {
    if (mobile[flag.mobile] !== web[flag.web]) {
      drift.push(
        `${label}: ${flag.mobile}=${show(mobile[flag.mobile])}, but ${environment.web} ${flag.web}=${show(web[flag.web])}`,
      );
    }
  }
}

/** Every difference between the mobile profiles, the env templates, the web builds and the policy; empty when aligned. */
export function findReleaseFlagDrift({ webEnvs, envExamples = {}, easProfiles, policyDoc }) {
  const drift = [];
  const mappedProfiles = new Set(PROFILES.map((entry) => entry.profile));
  for (const profile of Object.keys(easProfiles)) {
    if (!mappedProfiles.has(profile)) {
      drift.push(`${EAS_FILE}: build profile "${profile}" has no web environment in check-release-flags.mjs`);
    }
  }

  for (const environment of WEB_ENVIRONMENTS) {
    const web = webEnvs[environment.environment] ?? {};
    for (const flag of FEATURE_FLAGS) {
      if (onOff(web[flag.web]) === undefined) {
        drift.push(`${environment.web}: ${flag.web} must be true or false, got ${show(web[flag.web])}`);
      }
    }
    if (environment.api && web.VITE_API_BASE_URL !== environment.api.webHost) {
      drift.push(
        `${environment.web}: VITE_API_BASE_URL=${show(web.VITE_API_BASE_URL)}, but the ${environment.environment} API on the web host is ${environment.api.webHost}`,
      );
    }
  }

  for (const target of PROFILES) {
    const mobile = easProfiles[target.profile]?.env;
    if (!mobile) {
      drift.push(`${EAS_FILE}: build profile "${target.profile}" (${target.environment}) is missing`);
      continue;
    }
    compareWithWeb(drift, `${EAS_FILE} ${target.profile}`, mobile, target, webEnvs);
  }

  for (const example of ENV_EXAMPLES) {
    const mobile = envExamples[example.file];
    if (!mobile) {
      drift.push(`${example.file}: missing`);
      continue;
    }
    compareWithWeb(drift, example.file, mobile, example, webEnvs);
  }

  const profileTable = policyProfileTable(policyDoc);
  if (!profileTable) {
    drift.push(`${POLICY_FILE}: no profile table with "Mobile build profile" and "Mirrors web build" columns`);
  } else {
    for (const target of PROFILES) {
      if (profileTable[target.profile] !== target.environment) {
        drift.push(
          `${POLICY_FILE}: the profile table maps ${target.profile} to ${show(profileTable[target.profile])}, but check-release-flags.mjs maps it to ${target.environment}`,
        );
      }
    }
  }

  const table = policyTable(policyDoc);
  if (!table) {
    drift.push(`${POLICY_FILE}: no flag table with "Web flag" and "Mobile flag" columns`);
    return drift;
  }
  for (const flag of FEATURE_FLAGS) {
    const row = table.get(flag.web);
    if (!row) {
      drift.push(`${POLICY_FILE}: the flag table has no row for ${flag.feature} (\`${flag.web}\`)`);
      continue;
    }
    for (const environment of WEB_ENVIRONMENTS) {
      const expected = onOff(webEnvs[environment.environment]?.[flag.web]);
      if (expected !== undefined && row[environment.environment] !== expected) {
        drift.push(
          `${POLICY_FILE}: ${flag.feature} in ${environment.environment} reads ${show(row[environment.environment])}, but the builds have it ${expected}`,
        );
      }
    }
  }
  return drift;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const drift = findReleaseFlagDrift(loadReleaseFlagSources());
  if (drift.length > 0) {
    console.error(`Release flag parity failed: ${drift.length} difference(s).`);
    for (const line of drift) console.error(`- ${line}`);
    process.exitCode = 1;
  } else {
    console.log(
      `Release flag parity passed: ${PROFILES.length} mobile profiles, ${ENV_EXAMPLES.length} env templates and ${POLICY_FILE} agree with the web builds (${FEATURE_FLAGS.length} flags).`,
    );
  }
}
