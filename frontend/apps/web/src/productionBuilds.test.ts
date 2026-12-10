import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  AXIOS_FETCH_ADAPTER_EXPORTS,
  isAxiosFetchAdapterImport,
  routerProductionFile,
} from '../vite-plugins/productionBuilds';

const require = createRequire(import.meta.url);
const packageDir = (name: string) => dirname(require.resolve(`${name}/package.json`));

describe('production builds of the libraries', () => {
  it('swaps react-router development files for the production files next to them', () => {
    const resolved = require.resolve('react-router');
    expect(resolved).toMatch(/[\\/]dist[\\/]development[\\/]/);

    const production = routerProductionFile(resolved);
    expect(production).toMatch(/[\\/]dist[\\/]production[\\/]/);
    expect(routerProductionFile('/x/node_modules/react-router/dist/development/index.mjs', () => false)).toBeNull();
    expect(routerProductionFile('/x/node_modules/other/dist/development/index.mjs', () => true)).toBeNull();
  });

  it('differs from the development build only in its warnings', () => {
    // If a react-router upgrade changes this, look at the difference before keeping the swap.
    const dist = join(packageDir('react-router'), 'dist');
    const flag = (variant: string) => {
      const sources = readdirSync(join(dist, variant))
        .filter((file) => file.endsWith('.mjs'))
        .map((file) => readFileSync(join(dist, variant, file), 'utf8'))
        .join('\n');
      return [...sources.matchAll(/var ENABLE_DEV_WARNINGS = (true|false);/g)].map((match) => match[1]);
    };
    expect(flag('development')).toEqual(['true']);
    expect(flag('production')).toEqual(['false']);
  });

  it('replaces only the fetch adapter import of axios, with every name axios reads from it', () => {
    const adapters = join(packageDir('axios'), 'lib', 'adapters', 'adapters.js');
    expect(isAxiosFetchAdapterImport('./fetch.js', adapters)).toBe(true);
    expect(isAxiosFetchAdapterImport('./xhr.js', adapters)).toBe(false);
    expect(isAxiosFetchAdapterImport('./fetch.js', '/repo/src/api/client.ts')).toBe(false);

    const source = readFileSync(adapters, 'utf8');
    expect(source).toContain("import * as fetchAdapter from './fetch.js';");
    const used = new Set([...source.matchAll(/fetchAdapter\.(\w+)/g)].map((match) => match[1]));
    expect([...used].every((name) => (AXIOS_FETCH_ADAPTER_EXPORTS as readonly string[]).includes(name))).toBe(true);
    // The browser adapter comes before fetch, so fetch is never chosen in a browser.
    const defaults = readFileSync(join(packageDir('axios'), 'lib', 'defaults', 'index.js'), 'utf8');
    expect(defaults).toContain("adapter: ['xhr', 'http', 'fetch'],");
  });
});
