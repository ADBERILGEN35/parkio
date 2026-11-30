import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ENVIRONMENTS,
  FEATURE_FLAGS,
  findReleaseFlagDrift,
  loadReleaseFlagSources,
  parseEnvFile,
} from './check-release-flags.mjs';

/** A synthetic, aligned set of sources: every flag on, one profile per environment. */
function alignedSources() {
  const webEnvs = {};
  const easProfiles = {};
  for (const environment of ENVIRONMENTS) {
    const web = { VITE_APP_ENV: environment.environment, VITE_API_BASE_URL: 'https://api.example.test/api/v1' };
    const mobile = {
      EXPO_PUBLIC_APP_ENV: environment.mobileAppEnv,
      EXPO_PUBLIC_API_BASE_URL: 'https://api.example.test/api/v1',
    };
    for (const flag of FEATURE_FLAGS) {
      web[flag.web] = 'true';
      mobile[flag.mobile] = 'true';
    }
    webEnvs[environment.environment] = web;
    for (const profile of environment.mobileProfiles) {
      easProfiles[profile] = { env: { ...mobile } };
    }
  }
  const header = `| Feature | Web flag | Mobile flag | ${ENVIRONMENTS.map((e) => e.environment).join(' | ')} |`;
  const divider = `|${' --- |'.repeat(3 + ENVIRONMENTS.length)}`;
  const rows = FEATURE_FLAGS.map(
    (flag) =>
      `| ${flag.feature} | \`${flag.web}\` | \`${flag.mobile}\` | ${ENVIRONMENTS.map(() => 'on').join(' | ')} |`,
  );
  const policyDoc = ['## Feature flags per environment', '', header, divider, ...rows, ''].join('\n');
  return { webEnvs, easProfiles, policyDoc };
}

test('the repository: each mobile build profile enables the same features as the web build (#679)', () => {
  assert.deepEqual(findReleaseFlagDrift(loadReleaseFlagSources()), []);
});

test('aligned sources report no drift', () => {
  assert.deepEqual(findReleaseFlagDrift(alignedSources()), []);
});

test('reports a mobile profile whose flag differs from the web build', () => {
  const sources = alignedSources();
  sources.easProfiles['hosted-beta'].env.EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED = 'false';
  const drift = findReleaseFlagDrift(sources);
  assert.equal(drift.length, 1);
  assert.match(drift[0], /hosted-beta.*EXPO_PUBLIC_MUNICIPAL_DISCOVERY_ENABLED=false.*VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED=true/);
});

test('reports a flag a mobile profile leaves unset', () => {
  const sources = alignedSources();
  delete sources.easProfiles.production.env.EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED;
  assert.match(findReleaseFlagDrift(sources).join('\n'), /production.*EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED=\(unset\)/);
});

test('reports a web flag that is not true or false', () => {
  const sources = alignedSources();
  sources.webEnvs['invite-production'].VITE_SMART_PARKING_ASSISTANT_ENABLED = 'yes';
  assert.match(findReleaseFlagDrift(sources).join('\n'), /VITE_SMART_PARKING_ASSISTANT_ENABLED must be true or false/);
});

test('reports a different API or app environment', () => {
  const sources = alignedSources();
  sources.easProfiles.production.env.EXPO_PUBLIC_API_BASE_URL = 'https://other.example.test/api/v1';
  sources.easProfiles.preview.env.EXPO_PUBLIC_APP_ENV = 'production';
  const drift = findReleaseFlagDrift(sources).join('\n');
  assert.match(drift, /production.*EXPO_PUBLIC_API_BASE_URL/);
  assert.match(drift, /preview.*EXPO_PUBLIC_APP_ENV=production/);
});

test('reports a build profile that no environment maps', () => {
  const sources = alignedSources();
  sources.easProfiles.staging = { env: {} };
  assert.match(findReleaseFlagDrift(sources).join('\n'), /"staging"/);
});

test('reports a release policy table that disagrees with the builds', () => {
  const sources = alignedSources();
  sources.policyDoc = sources.policyDoc.replace(
    /(\| Public Explore \|[^\n]*\| )on( \|)$/m,
    '$1off$2',
  );
  assert.match(findReleaseFlagDrift(sources).join('\n'), /mobile-release-policy\.md.*Public Explore/);
});

test('reports a release policy without the table', () => {
  const sources = alignedSources();
  sources.policyDoc = '# Mobile release policy\n';
  assert.match(findReleaseFlagDrift(sources).join('\n'), /mobile-release-policy\.md/);
});

test('parseEnvFile reads KEY=VALUE lines and ignores comments and quotes', () => {
  assert.deepEqual(parseEnvFile('# comment\nA=true\n\nB="x y"\n  C = false  \n'), {
    A: 'true',
    B: 'x y',
    C: 'false',
  });
});
