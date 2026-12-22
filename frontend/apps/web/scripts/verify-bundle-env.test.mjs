import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { exampleMapKeys } from './example-env-map-keys.mjs';

const script = fileURLToPath(new URL('./verify-bundle-env.mjs', import.meta.url));
const placeholder = 'fixture-map-key-not-a-real-provider-key';

function runVerifier(env, expectedAppEnv = 'hosted-beta', extraArgs = []) {
  const fixture = mkdtempSync(join(tmpdir(), 'parkio-bundle-env-'));
  const assets = join(fixture, 'assets');
  mkdirSync(assets);
  // Vite 6 emits safe identifier keys without quotes in its minified object literal.
  const members = Object.entries(env)
    .map(([key, value]) => `${key}:${JSON.stringify(value)}`)
    .join(',');
  writeFileSync(
    join(assets, 'app.js'),
    `const injected={${members}};globalThis.__fixture=injected;`,
  );
  try {
    const args = [script, '--dist', fixture, '--app-env', expectedAppEnv, ...extraArgs];
    const result = spawnSync(process.execPath, args, { encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

test('accepts a production-like bundle with all required public values', () => {
  const result = runVerifier({
    VITE_APP_ENV: 'hosted-beta',
    VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
    VITE_MAPTILER_KEY: placeholder,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /VITE_MAPTILER_KEY = PRESENT/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(placeholder));
});

test('accepts an invite-production bundle with required public values', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'invite-production',
      VITE_API_BASE_URL: 'https://api.parkio.dev/api/v1',
      VITE_MAPTILER_KEY: placeholder,
    },
    'invite-production',
  );

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /production_like=true/);
  assert.match(result.stdout, /VITE_MAPTILER_KEY = PRESENT/);
});

test('rejects an invite-production bundle without MapTiler configuration', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'invite-production',
      VITE_API_BASE_URL: 'https://api.parkio.dev/api/v1',
    },
    'invite-production',
  );

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /VITE_MAPTILER_KEY is MISSING/);
});

test('rejects a missing required public value without printing any other value', () => {
  const result = runVerifier({
    VITE_APP_ENV: 'hosted-beta',
    VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
  });

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /VITE_MAPTILER_KEY is MISSING/);
});

test('rejects an empty required public value', () => {
  const result = runVerifier({
    VITE_APP_ENV: 'hosted-beta',
    VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
    VITE_MAPTILER_KEY: '',
  });

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /VITE_MAPTILER_KEY is EMPTY/);
});

test('rejects wrong VITE_APP_ENV build-argument wiring', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'development',
      VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
      VITE_MAPTILER_KEY: placeholder,
    },
    'hosted-beta',
  );

  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /build-arg wiring is wrong/);
  assert.doesNotMatch(`${result.stdout}${result.stderr}`, new RegExp(placeholder));
});

test('PROD-MUNI-01 rejects production bundle with municipal discovery enabled', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'production',
      VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
      VITE_MAPTILER_KEY: placeholder,
      VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED: 'true',
    },
    'production',
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /PROD-MUNI-01 bake guard/);
});

test('PROD-MUNI-01 require-municipal false rejects municipal-on bundle', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'hosted-beta',
      VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
      VITE_MAPTILER_KEY: placeholder,
      VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED: 'true',
    },
    'hosted-beta',
    ['--require-municipal', 'false'],
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /must be false/);
});

test('PROD-MUNI-01 require-municipal true accepts municipal-on bundle', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'hosted-beta',
      VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
      VITE_MAPTILER_KEY: placeholder,
      VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED: 'true',
    },
    'hosted-beta',
    ['--require-municipal', 'true'],
  );
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

// The live API on the web host, as releases bake it (D-F4), and on the API host.
for (const liveApi of ['https://app.parkio.dev/api/v1', 'https://api.parkio.dev/api/v1']) {
  test(`P01F rejects hosted-beta live API bake with public Explore off (${liveApi})`, () => {
    const result = runVerifier(
      {
        VITE_APP_ENV: 'hosted-beta',
        VITE_API_BASE_URL: liveApi,
        VITE_MAPTILER_KEY: placeholder,
        VITE_PUBLIC_EXPLORE_ENABLED: 'false',
        VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED: 'true',
      },
      'hosted-beta',
    );
    assert.notEqual(result.status, 0);
    assert.match(`${result.stdout}${result.stderr}`, /P01F public Explore recurrence/);
  });

  test(`hosted-beta live API bake rejects municipal discovery off (${liveApi})`, () => {
    const result = runVerifier(
      {
        VITE_APP_ENV: 'hosted-beta',
        VITE_API_BASE_URL: liveApi,
        VITE_MAPTILER_KEY: placeholder,
        VITE_PUBLIC_EXPLORE_ENABLED: 'true',
        VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED: 'false',
      },
      'hosted-beta',
    );
    assert.notEqual(result.status, 0);
    assert.match(
      `${result.stdout}${result.stderr}`,
      /hosted-beta municipal discovery recurrence/,
    );
  });

  test(`P01F accepts hosted-beta live API bake with Explore and municipal on (${liveApi})`, () => {
    const result = runVerifier(
      {
        VITE_APP_ENV: 'hosted-beta',
        VITE_API_BASE_URL: liveApi,
        VITE_MAPTILER_KEY: placeholder,
        VITE_PUBLIC_EXPLORE_ENABLED: 'true',
        VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED: 'true',
      },
      'hosted-beta',
    );
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /VITE_PUBLIC_EXPLORE_ENABLED = true/);
    assert.match(result.stdout, /VITE_WEB_MUNICIPAL_DISCOVERY_ENABLED = true/);
  });
}

test('require-public-explore true rejects Explore-off bundle', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'hosted-beta',
      VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
      VITE_MAPTILER_KEY: placeholder,
      VITE_PUBLIC_EXPLORE_ENABLED: 'false',
    },
    'hosted-beta',
    ['--require-public-explore', 'true'],
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /VITE_PUBLIC_EXPLORE_ENABLED must be true/);
});

test('require-public-explore false rejects Explore-on bundle', () => {
  const result = runVerifier(
    {
      VITE_APP_ENV: 'hosted-beta',
      VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
      VITE_MAPTILER_KEY: placeholder,
      VITE_PUBLIC_EXPLORE_ENABLED: 'true',
    },
    'hosted-beta',
    ['--require-public-explore', 'false'],
  );
  assert.notEqual(result.status, 0);
  assert.match(`${result.stdout}${result.stderr}`, /must be false/);
});

test('refuses a production-like bundle that bakes an example-env map key (U17 CL-F05R)', () => {
  const examples = exampleMapKeys();
  assert.ok(examples.length >= 3, `expected the example-env map keys, found ${examples.length}`);
  for (const { file, value } of examples) {
    const result = runVerifier(
      {
        VITE_APP_ENV: 'invite-production',
        VITE_API_BASE_URL: 'https://api.parkio.dev/api/v1',
        VITE_MAPTILER_KEY: value,
      },
      'invite-production',
    );
    assert.notEqual(result.status, 0, `${file}: ${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /VITE_MAPTILER_KEY = PLACEHOLDER/);
    assert.match(result.stderr, /VITE_MAPTILER_KEY holds an example-env placeholder in the bundle/);
    assert.equal(`${result.stdout}${result.stderr}`.includes(value), false, `${file}: the value was printed`);
  }
});

test('refuses CHANGE_ME, dummy, placeholder variants in a production-like bundle (F-05R)', () => {
  const base = {
    VITE_APP_ENV: 'hosted-beta',
    VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1',
  };
  for (const value of ['CHANGE_ME', 'dummy', 'placeholder', '  change_me  ', 'DUMMY', 'Placeholder']) {
    const result = runVerifier({ ...base, VITE_MAPTILER_KEY: value });
    const output = `${result.stdout}${result.stderr}`;
    assert.notEqual(result.status, 0, result.stderr);
    assert.match(result.stdout, /VITE_MAPTILER_KEY = PLACEHOLDER/);
    assert.match(result.stderr, /VITE_MAPTILER_KEY holds an example-env placeholder in the bundle/);
    // Status text contains the word "placeholder"; only assert value-free logs for
    // forms that cannot collide with that vocabulary.
    if (value.trim().toLowerCase() !== 'placeholder') {
      assert.equal(output.includes(value.trim()), false, 'the value was printed');
    }
    if (value !== value.trim()) {
      assert.equal(output.includes(value), false, 'the padded value was printed');
    }
  }
  const synthetic = runVerifier({ ...base, VITE_MAPTILER_KEY: placeholder });
  assert.equal(synthetic.status, 0, synthetic.stderr);
  assert.match(synthetic.stdout, /VITE_MAPTILER_KEY = PRESENT/);
});

test('refuses a REPLACE_ME_ map key in a production-like bundle and accepts a realistic one', () => {
  const base = { VITE_APP_ENV: 'hosted-beta', VITE_API_BASE_URL: 'https://api.fixture.invalid/api/v1' };
  const refused = runVerifier({ ...base, VITE_MAPTILER_KEY: 'REPLACE_ME_other_key' });
  assert.notEqual(refused.status, 0, refused.stderr);
  assert.match(refused.stdout, /VITE_MAPTILER_KEY = PLACEHOLDER/);
  const accepted = runVerifier({ ...base, VITE_MAPTILER_KEY: 'Zq3x7Vb2Nw8Kp4Rt6Ym1' });
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.match(accepted.stdout, /VITE_MAPTILER_KEY = PRESENT/);
  assert.doesNotMatch(`${accepted.stdout}${accepted.stderr}`, /Zq3x7Vb2Nw8Kp4Rt6Ym1/);
});
