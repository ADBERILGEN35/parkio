import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  bootChunks,
  bootPreloadTags,
  budgetViolations,
  measureBundle,
  type BundleBudget,
} from '../vite-plugins/bootAssets';

function chunk(fileName: string, imports: string[] = [], dynamicImports: string[] = []) {
  return { type: 'chunk', fileName, imports, dynamicImports, code: `/*${fileName}*/` } as unknown as Rollup.OutputChunk;
}

function asset(fileName: string, bytes: number) {
  return { type: 'asset', fileName, source: new Uint8Array(bytes) } as unknown as Rollup.OutputAsset;
}

// The HTML's facade chunk imports main; main awaits App and i18n; App lazily imports a page.
const facade = chunk('assets/app-1.js', ['assets/main-1.js', 'assets/react-vendor-1.js']);
const bundle = Object.fromEntries(
  [
    chunk('assets/main-1.js', ['assets/react-vendor-1.js'], ['assets/App-1.js', 'assets/i18n-1.js']),
    chunk('assets/react-vendor-1.js'),
    chunk('assets/App-1.js', ['assets/lib-vendor-1.js'], ['assets/MapPage-1.js']),
    chunk('assets/i18n-1.js'),
    chunk('assets/lib-vendor-1.js'),
    chunk('assets/MapPage-1.js', ['assets/maplibre-1.js']),
    chunk('assets/maplibre-1.js'),
    asset('assets/main-1.css', 10),
    asset('assets/inter-latin-wght-normal-1.woff2', 100),
    asset('assets/inter-latin-ext-wght-normal-1.woff2', 200),
    asset('assets/material-symbols-subset-1.woff2', 50),
    asset('assets/inter-greek-wght-normal-1.woff2', 70),
  ].map((item) => [item.fileName, item]),
) as Rollup.OutputBundle;

describe('boot assets', () => {
  it('counts the start-up modules and leaves route pages and the map library out', () => {
    expect(bootChunks(bundle, facade).map((c) => c.fileName).sort()).toEqual([
      'assets/App-1.js',
      'assets/i18n-1.js',
      'assets/lib-vendor-1.js',
      'assets/main-1.js',
      'assets/react-vendor-1.js',
    ]);
  });

  it('preloads every start-up module and the start-up fonts from the entry HTML', () => {
    const hrefs = bootPreloadTags(bundle, facade, '/').map((tag) => `${tag.attrs.rel} ${tag.attrs.href}`);
    expect(hrefs).toEqual(
      expect.arrayContaining([
        'preload /assets/inter-latin-wght-normal-1.woff2',
        'preload /assets/inter-latin-ext-wght-normal-1.woff2',
        'preload /assets/material-symbols-subset-1.woff2',
        'modulepreload /assets/App-1.js',
        'modulepreload /assets/i18n-1.js',
        'modulepreload /assets/lib-vendor-1.js',
      ]),
    );
    expect(hrefs.join()).not.toMatch(/MapPage|maplibre|greek/);
  });

  it('reports every limit the output exceeds', () => {
    const measured = measureBundle(bundle, facade);
    expect(measured).toMatchObject({ bootFiles: 5, bootFontBytes: 350 });
    const budget: BundleBudget = { ...measured, bootFiles: 4, bootFontBytes: 349 };
    expect(budgetViolations(measured, budget)).toEqual(['bootFiles: 5 > 4', 'bootFontBytes: 350 > 349']);
    expect(budgetViolations(measured, { ...measured })).toEqual([]);
  });
});
