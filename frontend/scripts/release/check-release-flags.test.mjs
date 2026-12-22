import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ENV_EXAMPLES,
  FEATURE_FLAGS,
  PROFILES,
  WEB_ENVIRONMENTS,
  findReleaseFlagDrift,
  loadReleaseFlagSources,
  parseEnvFile,
} from './check-release-flags.mjs';

const HOSTED_BETA_API = WEB_ENVIRONMENTS.find((entry) => entry.environment === 'hosted-beta').api;

/**
 * A synthetic, aligned set of sources: every flag on, every profile and template mapped, the web
 * builds on the web host and the mobile builds on the API host.
 */
function alignedSources() {
  const webEnvs = {};
  for (const environment of WEB_ENVIRONMENTS) {
    const web = { VITE_APP_ENV: environment.environment, VITE_API_BASE_URL: HOSTED_BETA_API.webHost };
    for (const flag of FEATURE_FLAGS) web[flag.web] = 'true';
    webEnvs[environment.environment] = web;
  }
  const mobileFor = (appEnv) => {
    const mobile = { EXPO_PUBLIC_APP_ENV: appEnv, EXPO_PUBLIC_API_BASE_URL: HOSTED_BETA_API.apiHost };
    for (const flag of FEATURE_FLAGS) mobile[flag.mobile] = 'true';
    return mobile;
  };
  const easProfiles = {};
  for (const target of PROFILES) easProfiles[target.profile] = { env: mobileFor(target.appEnv) };
  const envExamples = {};
  for (const example of ENV_EXAMPLES) envExamples[example.file] = mobileFor(example.appEnv);
  const header = `| Feature | Web flag | Mobile flag | ${WEB_ENVIRONMENTS.map((e) => e.environment).join(' | ')} |`;
  const divider = `|${' --- |'.repeat(3 + WEB_ENVIRONMENTS.length)}`;
  const rows = FEATURE_FLAGS.map(
    (flag) =>
      `| ${flag.feature} | \`${flag.web}\` | \`${flag.mobile}\` | ${WEB_ENVIRONMENTS.map(() => 'on').join(' | ')} |`,
  );
  const profileRows = PROFILES.map(
    (target) => `| \`${target.profile}\` | ${target.environment}: \`some-file\` | api |`,
  );
  const policyDoc = [
    '## Feature flags per environment',
    '',
    '| Mobile build profile | Mirrors web build | API |',
    '| --- | --- | --- |',
    ...profileRows,
    '',
    header,
    divider,
    ...rows,
    '',
  ].join('\n');
  return { webEnvs, envExamples, easProfiles, policyDoc };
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

test('production mirrors the hosted-beta web build that serves its API today (#679 review)', () => {
  assert.deepEqual(
    PROFILES.find((target) => target.profile === 'production'),
    { profile: 'production', environment: 'hosted-beta', appEnv: 'production', compareApi: true },
  );
  const sources = alignedSources();
  sources.webEnvs['hosted-beta'].VITE_SMART_PARKING_ASSISTANT_ENABLED = 'false';
  sources.easProfiles.preview.env.EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED = 'false';
  sources.easProfiles['hosted-beta'].env.EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED = 'false';
  sources.envExamples['frontend/apps/mobile-v2/.env.hosted-beta.example'].EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED = 'false';
  sources.policyDoc = sources.policyDoc.replace(
    /(\| Smart Parking Assistant \|[^|]*\|[^|]*\| on \| )on( \|)/,
    '$1off$2',
  );
  const drift = findReleaseFlagDrift(sources);
  assert.equal(drift.length, 1);
  assert.match(drift[0], /eas\.json production: EXPO_PUBLIC_SMART_PARKING_ASSISTANT_ENABLED=true.*web-hosted-beta/);
});

test('reports a mobile env template that differs from its web build', () => {
  const sources = alignedSources();
  sources.envExamples['frontend/apps/mobile-v2/.env.hosted-beta.example'].EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED = 'false';
  assert.match(
    findReleaseFlagDrift(sources).join('\n'),
    /\.env\.hosted-beta\.example: EXPO_PUBLIC_PUBLIC_EXPLORE_ENABLED=false/,
  );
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

test('the hosted-beta web build calls the API on the web host, mobile on the API host (D-F4)', () => {
  assert.deepEqual(HOSTED_BETA_API, {
    apiHost: 'https://api.parkio.dev/api/v1',
    webHost: 'https://app.parkio.dev/api/v1',
  });
  for (const other of [HOSTED_BETA_API.apiHost, 'https://app.example.test/api/v1', undefined]) {
    const sources = alignedSources();
    sources.webEnvs['hosted-beta'].VITE_API_BASE_URL = other;
    const drift = findReleaseFlagDrift(sources);
    assert.equal(drift.length, 1, String(other));
    assert.match(drift[0], /release-bake\.env: VITE_API_BASE_URL=.*but the hosted-beta API on the web host is https:\/\/app\./);
  }
  const sources = alignedSources();
  sources.easProfiles.production.env.EXPO_PUBLIC_API_BASE_URL = HOSTED_BETA_API.webHost;
  delete sources.easProfiles.preview.env.EXPO_PUBLIC_API_BASE_URL;
  const drift = findReleaseFlagDrift(sources);
  assert.equal(drift.length, 2);
  assert.match(drift[0], /preview: EXPO_PUBLIC_API_BASE_URL=\(unset\), but the hosted-beta API host is https:\/\/api\./);
  assert.match(drift[1], /production: EXPO_PUBLIC_API_BASE_URL=https:\/\/app\..*, but the hosted-beta API host is https:\/\/api\./);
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

test('reports a policy profile table that maps a profile elsewhere', () => {
  const sources = alignedSources();
  sources.policyDoc = sources.policyDoc.replace('| `production` | hosted-beta:', '| `production` | invite-production:');
  assert.match(
    findReleaseFlagDrift(sources).join('\n'),
    /profile table maps production to invite-production, but check-release-flags\.mjs maps it to hosted-beta/,
  );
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
