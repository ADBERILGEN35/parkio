import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

const appRoot = path.join(__dirname, '../../..');
const read = (file: string) => fs.readFileSync(path.join(appRoot, file), 'utf8').replace(/\r\n/g, '\n');

/** Runs an expression with the helper of the release scripts; they are ES modules. */
function run(expression: string): unknown {
  const url = pathToFileURL(path.join(appRoot, 'scripts/release-analytics.mjs')).href;
  const code = `import * as m from ${JSON.stringify(url)}; console.log(JSON.stringify(${expression}));`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(result.stderr);
  return JSON.parse(result.stdout);
}

/** The names in PUBLIC_KEYS of the release script, which runs a build when it is loaded. */
const handedOver = () =>
  read('scripts/run-android-release.mjs')
    .match(/const PUBLIC_KEYS = \[[\s\S]*?\];/)![0]
    .match(/(?<=')EXPO_PUBLIC_[A-Z_]+(?=')/g)!;

const ON = {
  EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED: 'true',
  EXPO_PUBLIC_POSTHOG_KEY: 'phc_test',
  EXPO_PUBLIC_POSTHOG_HOST: 'https://analytics.example.test',
};

/** X-5: the analytics values are baked into the app, and a forgotten one was silent. */
describe('analytics values of a release build', () => {
  it('hands every public value that the app reads to the bundler', () => {
    const inApp = new Set(
      [read('src/config/env.ts'), read('src/services/productAnalytics.ts')]
        .join('\n')
        .match(/process\.env\.EXPO_PUBLIC_[A-Z_]+/g)
        ?.map((name) => name.replace('process.env.', '')),
    );
    // For local tests only: a release never collects into the test sink.
    inApp.delete('EXPO_PUBLIC_PRODUCT_ANALYTICS_ALLOW_TEST_SINK');
    expect(new Set(handedOver())).toEqual(inApp);
  });

  it.each([
    ['on with switch, key and host', ON, 'on (analytics.example.test)', 'true'],
    ['off without the switch', {}, 'off', 'false'],
    ['off with the switch turned off', { ...ON, EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED: 'false' }, 'off', 'false'],
  ])('says %s', (_what, env, text, vendorEnabled) => {
    // Handed on in words: Expo fills a name that is not set from .env.local or .env.production.
    expect(run(`m.analyticsState(${JSON.stringify(env)})`)).toEqual({
      text,
      handOn: {
        EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED: vendorEnabled,
        EXPO_PUBLIC_PRODUCT_ANALYTICS_ALLOW_TEST_SINK: 'false',
      },
    });
  });

  it.each([
    ['the key is missing', { ...ON, EXPO_PUBLIC_POSTHOG_KEY: '' }, 'EXPO_PUBLIC_POSTHOG_KEY'],
    ['the host is missing', { ...ON, EXPO_PUBLIC_POSTHOG_HOST: '' }, 'EXPO_PUBLIC_POSTHOG_HOST'],
    ['the key is a personal one', { ...ON, EXPO_PUBLIC_POSTHOG_KEY: 'phx_test' }, 'EXPO_PUBLIC_POSTHOG_KEY'],
    ['the host has no https', { ...ON, EXPO_PUBLIC_POSTHOG_HOST: 'http://a.example.test' }, 'EXPO_PUBLIC_POSTHOG_HOST'],
    ['the test sink is on', { EXPO_PUBLIC_PRODUCT_ANALYTICS_ALLOW_TEST_SINK: 'true' }, 'ALLOW_TEST_SINK'],
    ['the host is no address', { ...ON, EXPO_PUBLIC_POSTHOG_HOST: 'x' }, 'EXPO_PUBLIC_POSTHOG_HOST'],
    ['the switch is misspelt', { ...ON, EXPO_PUBLIC_PRODUCT_ANALYTICS_VENDOR_ENABLED: 'True' }, 'VENDOR_ENABLED'],
  ])('stops the build when %s, without printing a value', (_what, env, name) => {
    const { problem } = run(`m.analyticsState(${JSON.stringify(env)})`) as { problem: string };
    expect(problem).toContain(name);
    expect(problem).not.toContain('_test');
  });

  it('hands the state on before the bundler starts, and knows the keys the app accepts', () => {
    const script = read('scripts/run-android-release.mjs');
    expect(script).toMatch(/Object\.assign\(process\.env, analytics\.handOn\);[\s\S]*writeGitignoredEnvFile\(\);\nif/);
    const pattern = '/^phc_[A-Za-z0-9]+$/';
    expect(read('../../packages/product-analytics/src/posthogHttp.ts')).toContain(pattern);
    expect(read('scripts/release-analytics.mjs')).toContain(pattern);
  });

  it('transforms the code again when any public value changes', () => {
    const env = process.env;
    const babelConfig = jest.requireActual('../../../babel.config.js') as (api: unknown) => unknown;
    const keyNow = () => {
      let key = '';
      babelConfig({ cache: { using: (read: () => string) => (key = read()) } });
      return key;
    };
    for (const name of [...handedOver(), 'EXPO_PUBLIC_PRODUCT_ANALYTICS_ALLOW_TEST_SINK']) {
      const before = env[name];
      const unchanged = keyNow();
      env[name] = 'changed-value';
      expect(keyNow()).not.toBe(unchanged);
      if (before === undefined) delete env[name];
      else env[name] = before;
    }
  });
});
