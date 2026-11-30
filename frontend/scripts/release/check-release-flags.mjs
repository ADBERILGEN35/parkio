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
 * The web build of each environment and the mobile build profiles that ship to it. Mobile has
 * no `invite-production` app environment: its `production` store build is that environment's
 * client (same API). The local development API differs by host only (the Android emulator
 * reaches the machine's `localhost` as `10.0.2.2`), so it is not compared.
 */
export const ENVIRONMENTS = [
  {
    environment: 'development',
    web: 'frontend/apps/web/.env.example',
    mobileProfiles: ['development'],
    mobileAppEnv: 'development',
    compareApi: false,
  },
  {
    environment: 'hosted-beta',
    web: 'docker/web-hosted-beta.release-bake.env',
    mobileProfiles: ['preview', 'hosted-beta'],
    mobileAppEnv: 'hosted-beta',
    compareApi: true,
  },
  {
    environment: 'invite-production',
    web: 'docker/.env.invite-production.example',
    mobileProfiles: ['production'],
    mobileAppEnv: 'production',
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
  for (const environment of ENVIRONMENTS) {
    webEnvs[environment.environment] = parseEnvFile(readRepositoryFile(environment.web));
  }
  return {
    webEnvs,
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
    for (const environment of ENVIRONMENTS) {
      values[environment.environment] = row[header.indexOf(environment.environment)];
    }
    rows.set(webFlag, values);
  }
  return rows;
}

/** Every difference between the mobile profiles, the web builds and the policy; empty when aligned. */
export function findReleaseFlagDrift({ webEnvs, easProfiles, policyDoc }) {
  const drift = [];
  const mappedProfiles = new Set(ENVIRONMENTS.flatMap((environment) => environment.mobileProfiles));
  for (const profile of Object.keys(easProfiles)) {
    if (!mappedProfiles.has(profile)) {
      drift.push(`${EAS_FILE}: build profile "${profile}" has no web environment in check-release-flags.mjs`);
    }
  }

  for (const environment of ENVIRONMENTS) {
    const web = webEnvs[environment.environment] ?? {};
    for (const flag of FEATURE_FLAGS) {
      if (onOff(web[flag.web]) === undefined) {
        drift.push(`${environment.web}: ${flag.web} must be true or false, got ${show(web[flag.web])}`);
      }
    }
    for (const profile of environment.mobileProfiles) {
      const mobile = easProfiles[profile]?.env;
      if (!mobile) {
        drift.push(`${EAS_FILE}: build profile "${profile}" (${environment.environment}) is missing`);
        continue;
      }
      if (mobile.EXPO_PUBLIC_APP_ENV !== environment.mobileAppEnv) {
        drift.push(
          `${EAS_FILE} ${profile}: EXPO_PUBLIC_APP_ENV=${show(mobile.EXPO_PUBLIC_APP_ENV)}, expected ${environment.mobileAppEnv}`,
        );
      }
      if (environment.compareApi && mobile.EXPO_PUBLIC_API_BASE_URL !== web.VITE_API_BASE_URL) {
        drift.push(
          `${EAS_FILE} ${profile}: EXPO_PUBLIC_API_BASE_URL=${show(mobile.EXPO_PUBLIC_API_BASE_URL)}, but ${environment.web} VITE_API_BASE_URL=${show(web.VITE_API_BASE_URL)}`,
        );
      }
      for (const flag of FEATURE_FLAGS) {
        if (mobile[flag.mobile] !== web[flag.web]) {
          drift.push(
            `${EAS_FILE} ${profile}: ${flag.mobile}=${show(mobile[flag.mobile])}, but ${environment.web} ${flag.web}=${show(web[flag.web])}`,
          );
        }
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
    for (const environment of ENVIRONMENTS) {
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
      `Release flag parity passed: ${ENVIRONMENTS.length} environments, ${FEATURE_FLAGS.length} flags, mobile profiles and ${POLICY_FILE} agree with the web builds.`,
    );
  }
}
