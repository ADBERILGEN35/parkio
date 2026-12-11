import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  bootChunks,
  bootPreloadTags,
  budgetViolations,
  lazyModulesInBoot,
  measureBundle,
  NEVER_AT_START_UP,
  neverAtStartUpModulesInBoot,
  protectedModulesInBoot,
  PROTECTED_ON_DEMAND,
  STATIC_IMPORT_GROUPS,
  staticImportsOutOfGroup,
  groupCodeWithOtherPages,
  unmatchedRules,
  PAGE_MODULE,
  foldedModuleSizes,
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
        'preload /assets/material-symbols-subset-1.woff2',
        'modulepreload /assets/App-1.js',
        'modulepreload /assets/i18n-1.js',
        'modulepreload /assets/lib-vendor-1.js',
      ]),
    );
    expect(hrefs.join()).not.toMatch(/MapPage|maplibre|greek|latin-ext/);
  });

  it('reports every limit the output exceeds', () => {
    const measured = measureBundle(bundle, facade);
    expect(measured).toMatchObject({ bootFiles: 5, bootFontBytes: 350 });
    const budget: BundleBudget = { ...measured, bootFiles: 4, bootFontBytes: 349 };
    expect(budgetViolations(measured, budget)).toEqual(['bootFiles: 5 > 4', 'bootFontBytes: 350 > 349']);
    expect(budgetViolations(measured, { ...measured })).toEqual([]);
  });

  it('finds on-demand modules, and the sub-modules of a lazy page, folded into a start-up chunk', () => {
    const withModules = (item: Rollup.OutputChunk, moduleIds: string[], facadeModuleId: string | null) =>
      ({ ...item, moduleIds, facadeModuleId }) as Rollup.OutputChunk;
    const entry = { ...facade, facadeModuleId: '/index.html' } as Rollup.OutputChunk;
    const folded = {
      ...bundle,
      'assets/main-1.js': withModules(bundle['assets/main-1.js'] as Rollup.OutputChunk, ['/src/main.tsx'], '/src/main.tsx'),
      // A page and the sub-module only that page imports were merged into App's chunk: they now
      // load with every start-up. lib/format.ts is shared with App and belongs there.
      'assets/App-1.js': withModules(
        bundle['assets/App-1.js'] as Rollup.OutputChunk,
        ['/src/App.tsx', '/src/pages/admin/AdminSystemPage.tsx', '/src/pages/admin/AdminSystemPage.parts.tsx', '/src/lib/format.ts'],
        '/src/App.tsx',
      ),
      'assets/i18n-1.js': withModules(bundle['assets/i18n-1.js'] as Rollup.OutputChunk, ['/src/i18n/index.ts'], '/src/i18n/index.ts'),
      'assets/lib-vendor-1.js': withModules(bundle['assets/lib-vendor-1.js'] as Rollup.OutputChunk, ['/nm/sonner.js'], null),
      'assets/react-vendor-1.js': withModules(bundle['assets/react-vendor-1.js'] as Rollup.OutputChunk, ['/nm/react.js'], null),
    } as Rollup.OutputBundle;
    const graph: Record<string, { importedIds: string[]; dynamicallyImportedIds: string[] }> = {
      '/index.html': { importedIds: ['/src/main.tsx'], dynamicallyImportedIds: [] },
      '/src/main.tsx': { importedIds: ['/nm/react.js'], dynamicallyImportedIds: ['/src/App.tsx', '/src/i18n/index.ts'] },
      '/src/App.tsx': { importedIds: ['/nm/sonner.js', '/src/lib/format.ts', '/src/routing/route-elements.tsx'], dynamicallyImportedIds: [] },
      '/src/routing/route-elements.tsx': { importedIds: [], dynamicallyImportedIds: ['/src/pages/admin/AdminSystemPage.tsx'] },
      '/src/i18n/index.ts': { importedIds: [], dynamicallyImportedIds: [] },
      '/src/pages/admin/AdminSystemPage.tsx': { importedIds: ['/src/pages/admin/AdminSystemPage.parts.tsx', '/src/lib/format.ts'], dynamicallyImportedIds: [] },
      '/src/pages/admin/AdminSystemPage.parts.tsx': { importedIds: [], dynamicallyImportedIds: [] },
      '/src/lib/format.ts': { importedIds: [], dynamicallyImportedIds: [] },
      '/nm/sonner.js': { importedIds: [], dynamicallyImportedIds: [] },
      '/nm/react.js': { importedIds: [], dynamicallyImportedIds: [] },
    };
    const info = (id: string) => graph[id] ?? null;

    expect(lazyModulesInBoot(folded, entry, info)).toEqual([
      '/src/pages/admin/AdminSystemPage.tsx',
      '/src/pages/admin/AdminSystemPage.parts.tsx',
    ]);
    const unfolded = {
      ...folded,
      'assets/App-1.js': withModules(
        bundle['assets/App-1.js'] as Rollup.OutputChunk,
        ['/src/App.tsx', '/src/lib/format.ts'],
        '/src/App.tsx',
      ),
    } as Rollup.OutputBundle;
    expect(lazyModulesInBoot(unfolded, entry, info)).toEqual([]);
  });

  it('refuses the protected on-demand code in the start-up files and allows small folded helpers', () => {
    const repo = '/repo/frontend';
    const folded = [
      `${repo}/apps/web/src/i18n/catalogues/en.ts`,
      `${repo}/apps/web/src/i18n/locales/en/map.json`,
      `${repo}/apps/web/src/i18n/catalogues/staff.ts`,
      `${repo}/apps/web/src/i18n/locales/tr/admin.json`,
      `${repo}/apps/web/src/i18n/locales/tr/moderation.json`,
      `${repo}/apps/web/src/pages/admin/AdminShell.tsx`,
      `${repo}/apps/web/src/pages/ModerationPage.reports.tsx`,
      `${repo}/apps/web/src/pages/AnalyticsPage.tsx`,
      `${repo}/node_modules/.pnpm/maplibre-gl@6.4.1/node_modules/maplibre-gl/dist/maplibre-gl.js`,
      `${repo}/node_modules/.pnpm/react-map-gl@8.1.3/node_modules/react-map-gl/dist/maplibre.js`,
      `${repo}/node_modules/@vis.gl/react-maplibre/dist/index.js`,
      // Windows ids and a query suffix are read as the same paths.
      'C:\\repo\\frontend\\apps\\web\\src\\pages\\admin\\AdminSystemPage.tsx',
      `${repo}/apps/web/src/i18n/locales/en/common.json?import`,
    ];
    // Small shared parts of lazy pages: the start-up budget limits what folding them costs.
    const allowed = [
      `${repo}/apps/web/src/components/product/ProductCard.tsx`,
      `${repo}/apps/web/src/lib/fieldErrorMessage.ts`,
      `${repo}/apps/web/src/lib/municipalDiscoveryRadius.ts`,
      `${repo}/packages/geo/src/distance.ts`,
      `${repo}/apps/web/src/i18n/locales/tr/map.json`,
      // Shared display of moderation decisions: a user's own spot shows it too.
      `${repo}/apps/web/src/components/moderation/ModerationDecisionCard.tsx`,
    ];

    expect(protectedModulesInBoot([...allowed, ...folded])).toEqual(folded);
    expect(protectedModulesInBoot(allowed)).toEqual([]);
  });

  it('names every protected rule that matches no module of a build', () => {
    const repo = '/repo/frontend';
    const build = [
      `${repo}/apps/web/src/i18n/catalogues/en.ts`,
      `${repo}/apps/web/src/i18n/catalogues/staff.ts`,
      `${repo}/apps/web/src/i18n/locales/en/common.json`,
      `${repo}/apps/web/src/i18n/locales/tr/admin.json`,
      `${repo}/apps/web/src/i18n/locales/tr/analytics.json`,
      `${repo}/apps/web/src/i18n/locales/tr/moderation.json`,
      'C:\\repo\\frontend\\apps\\web\\src\\pages\\admin\\AdminShell.tsx',
      `${repo}/apps/web/src/pages/ModerationPage.tsx?v=1`,
      `${repo}/apps/web/src/components/moderation/DecisionBadge.tsx`,
      `${repo}/node_modules/maplibre-gl/dist/maplibre-gl.js`,
      `${repo}/node_modules/react-map-gl/dist/maplibre.js`,
      `${repo}/node_modules/@vis.gl/react-maplibre/dist/index.js`,
      `${repo}/packages/api-client/src/moderation.ts`,
      `${repo}/packages/api-client/src/admin.ts`,
      'C:\\repo\\frontend\\packages\\api-client\\src\\analytics.ts',
      `${repo}/packages/api-client/src/appeal.ts`,
    ];

    // AnalyticsPage was renamed: its rule matches nothing and must be named.
    expect(unmatchedRules(build).map(String)).toEqual([String(/\/src\/pages\/AnalyticsPage(\.[\w-]+)*\.tsx?$/)]);
    expect(unmatchedRules([...build, `${repo}/apps/web/src/pages/AnalyticsPage.tsx`])).toEqual([]);
    expect(unmatchedRules(build, [/\/src\/pages\/moderation\//]).map(String)).toEqual([String(/\/src\/pages\/moderation\//)]);
    expect(PROTECTED_ON_DEMAND.length).toBeGreaterThan(0);
  });

  it('refuses the API clients that load on first use in any start-up file, and allows their own chunk', () => {
    const clients = '/repo/frontend/packages/api-client/src';
    const onDemand = [`${clients}/moderation.ts`, `${clients}/admin.ts`, `${clients}/analytics.ts`, `${clients}/appeal.ts`];
    const withModules = (fileName: string, moduleIds: string[], dynamicImports: string[] = []) =>
      ({ ...bundle[fileName], moduleIds, dynamicImports: [...(bundle[fileName] as Rollup.OutputChunk).dynamicImports, ...dynamicImports] }) as unknown as Rollup.OutputChunk;
    const build = (changed: Record<string, Rollup.OutputChunk>) =>
      ({
        ...Object.fromEntries(
          Object.entries(bundle).map(([fileName, item]) => [fileName, item.type === 'chunk' ? { ...item, moduleIds: [] } : item]),
        ),
        ...changed,
      }) as Rollup.OutputBundle;

    // As built: sdk.ts sits in a chunk that main awaits (App here), and its import() of the clients'
    // chunk is one level further, like a route page.
    const asBuilt = build({
      'assets/App-1.js': withModules('assets/App-1.js', ['/repo/frontend/apps/web/src/app/sdk.ts'], ['assets/sdkOnDemand-1.js']),
      'assets/sdkOnDemand-1.js': { ...chunk('assets/sdkOnDemand-1.js'), moduleIds: onDemand } as unknown as Rollup.OutputChunk,
    });
    expect(neverAtStartUpModulesInBoot(asBuilt, facade)).toEqual([]);

    // A start-up module imports a creator from the package again: the client is in a start-up chunk.
    const windowsId = 'C:\\repo\\frontend\\packages\\api-client\\src\\moderation.ts';
    const imported = build({ 'assets/main-1.js': withModules('assets/main-1.js', ['/repo/frontend/apps/web/src/main.tsx', windowsId]) });
    expect(neverAtStartUpModulesInBoot(imported, facade)).toEqual([windowsId]);

    // Folded into a chunk that main awaits.
    const folded = build({ 'assets/i18n-1.js': withModules('assets/i18n-1.js', [`${clients}/appeal.ts`]) });
    expect(neverAtStartUpModulesInBoot(folded, facade)).toEqual([`${clients}/appeal.ts`]);
    expect(NEVER_AT_START_UP).toHaveLength(4);
  });

  it('fails a build whose pages the page pattern no longer finds', () => {
    const app = '/repo/frontend/apps/web/src';
    const renamed = [`${app}/screens/MapScreen.tsx`, `${app}/i18n/catalogues/en.ts`];
    expect(unmatchedRules(renamed).map(String)).toContain(String(PAGE_MODULE));
    expect(unmatchedRules([...renamed, `${app}/pages/MapPage.tsx`]).map(String)).not.toContain(String(PAGE_MODULE));
  });

  it('measures the folded modules in the start-up chunks', () => {
    const withRendered = (fileName: string, modules: Record<string, number>) =>
      ({
        ...chunk(fileName),
        modules: Object.fromEntries(Object.entries(modules).map(([id, renderedLength]) => [id, { renderedLength }])),
      }) as unknown as Rollup.OutputChunk;
    const measured = {
      'assets/App-1.js': withRendered('assets/App-1.js', { '/src/App.tsx': 900, '/src/lib/fieldErrorMessage.ts': 420 }),
      'assets/runtime-1.js': withRendered('assets/runtime-1.js', { '/src/components/product/ProductCard.tsx': 310 }),
    } as Rollup.OutputBundle;

    expect(
      foldedModuleSizes(measured, ['/src/lib/fieldErrorMessage.ts', '/src/components/product/ProductCard.tsx']),
    ).toEqual([
      { id: '/src/lib/fieldErrorMessage.ts', bytes: 420 },
      { id: '/src/components/product/ProductCard.tsx', bytes: 310 },
    ]);
  });

  describe('static imports of on-demand code', () => {
    const app = '/repo/frontend/apps/web/src';
    const graph = (...chunks: Array<[string, string[], string[], string[]?]>) =>
      Object.fromEntries(
        chunks.map(([fileName, moduleIds, imports, dynamicImports = []]) => [
          fileName,
          { ...chunk(fileName, imports, dynamicImports), moduleIds },
        ]),
      ) as unknown as Rollup.OutputBundle;

    it('refuses a public page that imports a staff page chunk statically, as the status badge made the map do', () => {
      // Rollup merged the small shared badge into the staff system page's chunk.
      const bundle = graph(
        ['assets/App-1.js', [`${app}/App.tsx`], [], ['assets/MapPage-1.js', 'assets/AdminSystemPage-1.js']],
        ['assets/MapPage-1.js', [`${app}/pages/MapPage.tsx`], ['assets/AdminSystemPage-1.js']],
        [
          'assets/AdminSystemPage-1.js',
          [`${app}/pages/admin/AdminSystemPage.tsx`, '/repo/frontend/packages/ui/src/components/SoftBadge.tsx'],
          [],
        ],
      );

      expect(staticImportsOutOfGroup(bundle)).toEqual([
        {
          group: 'staff-only',
          chunk: 'assets/AdminSystemPage-1.js',
          module: `${app}/pages/admin/AdminSystemPage.tsx`,
          importer: 'assets/MapPage-1.js',
        },
      ]);
    });

    it('allows dynamic imports from anywhere and static imports between staff chunks', () => {
      const bundle = graph(
        ['assets/App-1.js', [`${app}/App.tsx`], [], ['assets/AdminUsersPage-1.js', 'assets/en-1.js']],
        ['assets/AdminUsersPage-1.js', [`${app}/pages/admin/AdminUsersPage.tsx`], ['assets/AdminShell-1.js']],
        ['assets/AdminShell-1.js', [`${app}/pages/admin/AdminShell.tsx`], []],
        ['assets/en-1.js', [`${app}/i18n/catalogues/en.ts`, `${app}/i18n/locales/en/map.json`], []],
      );

      expect(staticImportsOutOfGroup(bundle)).toEqual([]);
    });

    it('refuses a static import of the English catalogue, Windows ids included', () => {
      const bundle = graph(
        ['assets/i18n-1.js', ['C:\\repo\\frontend\\apps\\web\\src\\i18n\\index.ts'], ['assets/en-1.js']],
        ['assets/en-1.js', ['C:\\repo\\frontend\\apps\\web\\src\\i18n\\catalogues\\en.ts'], []],
      );

      expect(staticImportsOutOfGroup(bundle).map(({ group, importer }) => `${group} ${importer}`)).toEqual([
        'English catalogue assets/i18n-1.js',
      ]);
      expect(STATIC_IMPORT_GROUPS.map(({ name }) => name)).toEqual(['staff-only', 'English catalogue']);
    });

    it('refuses staff code that a public page imports statically into its own chunk', () => {
      // No static import crosses chunks here: only the chunk's contents show it.
      const bundle = graph(
        ['assets/App-1.js', [`${app}/App.tsx`], [], ['assets/ProfilePage-1.js', 'assets/AdminUsersPage-1.js']],
        [
          'assets/ProfilePage-1.js',
          [`${app}/pages/ProfilePage.tsx`, `${app}/pages/admin/adminPageHelpers.ts`],
          [],
        ],
        ['assets/AdminUsersPage-1.js', [`${app}/pages/admin/AdminUsersPage.tsx`, `${app}/lib/format.ts`], []],
        ['assets/en-1.js', [`${app}/i18n/catalogues/en.ts`], []],
      );

      expect(staticImportsOutOfGroup(bundle)).toEqual([]);
      expect(groupCodeWithOtherPages(bundle)).toEqual([
        {
          group: 'staff-only',
          chunk: 'assets/ProfilePage-1.js',
          module: `${app}/pages/admin/adminPageHelpers.ts`,
          page: `${app}/pages/ProfilePage.tsx`,
        },
      ]);
    });

    it('allows a staff page with shared code, and finds a page in an English chunk, Windows ids included', () => {
      const bundle = graph(
        [
          'assets/ModerationPage-1.js',
          [
            `${app}/pages/ModerationPage.tsx`,
            `${app}/pages/ModerationPage.reports.tsx`,
            `${app}/components/moderation/DecisionPanel.tsx`,
          ],
          [],
        ],
        [
          'assets/en-1.js',
          [
            'C:\\repo\\frontend\\apps\\web\\src\\i18n\\catalogues\\en.ts',
            'C:\\repo\\frontend\\apps\\web\\src\\pages\\profile\\LanguagePage.tsx',
          ],
          [],
        ],
      );

      expect(groupCodeWithOtherPages(bundle).map(({ group, page }) => `${group} ${page}`)).toEqual([
        'English catalogue C:\\repo\\frontend\\apps\\web\\src\\pages\\profile\\LanguagePage.tsx',
      ]);
    });
  });
});
