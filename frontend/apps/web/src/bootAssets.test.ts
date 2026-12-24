import { readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { rollup, type ModuleInfo } from 'rollup';
import type { HtmlTagDescriptor, Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  bootAssetsPlugin,
  bootChunks,
  lazyEntriesInBoot,
  measureVisitorPaths,
  VISITOR_PATHS,
  visitorPathFiles,
  visitorPathsOf,
  assistantModulesOnPaths,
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
      `${repo}/apps/web/src/features/smart-parking-assistant/MapAssistant.tsx`,
      `${repo}/apps/web/src/lib/assistantUrlState.ts`,
      `${repo}/apps/web/src/components/parking/InlineConfirmPanel.tsx`,
      `${repo}/apps/web/src/components/ConfirmDialog.tsx`,
      `${repo}/packages/validation/src/quick-actions.ts`,
      `${repo}/apps/web/src/components/product/SpotDirectionsButton.tsx`,
    ];

    // AnalyticsPage was renamed: its rule matches nothing and must be named.
    expect(unmatchedRules(build).map(String)).toEqual([String(/\/src\/pages\/AnalyticsPage(\.[\w-]+)*\.tsx?$/)]);
    expect(unmatchedRules([...build, `${repo}/apps/web/src/pages/AnalyticsPage.tsx`])).toEqual([]);
    expect(unmatchedRules(build, [/\/src\/pages\/moderation\//]).map(String)).toEqual([String(/\/src\/pages\/moderation\//)]);
    // The assistant's folder was renamed: with the switch off, nothing else would say so.
    const assistantMoved = build.map((id) => id.replace('/smart-parking-assistant/', '/assistant/'));
    expect(unmatchedRules(assistantMoved).map(String).filter((rule) => rule.includes('assistant'))).toHaveLength(2);
    // A part kept out of the folding was renamed: it would be folded again.
    for (const part of ['InlineConfirmPanel', 'SpotDirectionsButton']) {
      const partRenamed = build.map((id) => id.replace(`/${part}.tsx`, '/Renamed.tsx'));
      expect(unmatchedRules(partRenamed).map(String).filter((rule) => rule.includes(part))).toHaveLength(1);
    }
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

describe('modules loaded with import() in the start-up files (WX-26)', () => {
  // Rollup folds a chunk under experimentalMinChunkSize into a neighbour, a start-up chunk
  // included, when the move runs no side effect earlier. A small lazy component then loads with
  // every start-up, and its import() only resolves at once. App runs code when it loads, as the
  // real one does, so it keeps a chunk of its own that main awaits.
  async function startUp({ sideEffect }: { sideEffect: boolean }) {
    const sources: Record<string, string> = {
      '/src/main.ts': "import { shell } from './shell.ts'; shell(); import('./App.ts').then((m) => m.app());",
      '/src/shell.ts': "export function shell() { document.title = 'Parkio'; }",
      '/src/App.ts':
        "import { shell } from './shell.ts'; document.documentElement.lang = 'tr';\n" +
        "export function app() { shell(); return import('./components/ReportDialog.ts'); }",
      '/src/components/ReportDialog.ts':
        (sideEffect ? "document.body.dataset.dialog = 'loaded';\n" : '') +
        "export default function ReportDialog() { return 'Report this place'; }",
    };
    let moduleInfo: (id: string) => ModuleInfo | null = () => null;
    const build = await rollup({
      input: '/src/main.ts',
      logLevel: 'silent',
      plugins: [
        {
          name: 'in-memory',
          resolveId: (source, importer) => (importer ? posix.resolve(posix.dirname(importer), source) : source),
          load: (id) => sources[id],
          generateBundle() {
            moduleInfo = (id) => this.getModuleInfo(id);
          },
        },
      ],
    });
    // The value the web build uses (vite.config.ts).
    const { output } = await build.generate({ format: 'es', experimentalMinChunkSize: 3000 });
    const bundle = Object.fromEntries(output.map((item) => [item.fileName, item])) as Rollup.OutputBundle;
    const main = output.find((item) => item.type === 'chunk' && item.isEntry)!;
    // The HTML entry's facade, which imports the main script.
    const entry = { ...chunk('index.html', [main.fileName]), facadeModuleId: '/src/main.ts', moduleIds: [] } as Rollup.OutputChunk;
    const folded = lazyModulesInBoot(bundle, entry, moduleInfo);
    return { folded, lazyEntries: lazyEntriesInBoot(bundle, folded, moduleInfo) };
  }

  it('finds a small lazy component that Rollup folded into a start-up chunk', async () => {
    const { folded, lazyEntries } = await startUp({ sideEffect: false });

    expect(folded).toEqual(['/src/components/ReportDialog.ts']);
    expect(lazyEntries).toEqual(['/src/components/ReportDialog.ts']);
  });

  it('finds nothing when the lazy component runs a side effect, which keeps it in a chunk of its own', async () => {
    const { folded, lazyEntries } = await startUp({ sideEffect: true });

    expect(folded).toEqual([]);
    expect(lazyEntries).toEqual([]);
  });

  it('refuses only what something loads with import(): a page, not the helper that came with it', () => {
    const app = 'C:\\repo\\frontend\\apps\\web\\src';
    const page = `${app}\\pages\\ReportsPage.tsx`;
    const part = `${app}\\pages\\ReportsPage.parts.tsx`;
    const helper = `${app}\\lib\\format.ts`;
    const graph: Record<string, { importedIds: string[]; dynamicallyImportedIds: string[] }> = {
      [`${app}\\routing\\route-elements.tsx`]: { importedIds: [], dynamicallyImportedIds: [page] },
      [page]: { importedIds: [part, helper], dynamicallyImportedIds: [] },
      [part]: { importedIds: [], dynamicallyImportedIds: [] },
      [helper]: { importedIds: [], dynamicallyImportedIds: [] },
    };
    const built = {
      'assets/App-1.js': {
        ...chunk('assets/App-1.js'),
        moduleIds: [`${app}\\routing\\route-elements.tsx`, page, part, helper],
      },
    } as unknown as Rollup.OutputBundle;

    expect(lazyEntriesInBoot(built, [page, part, helper], (id) => graph[id] ?? null)).toEqual([page]);
    expect(lazyEntriesInBoot(built, [part, helper], (id) => graph[id] ?? null)).toEqual([]);
  });
});

describe('what one visitor downloads (D-F3, WX-37)', () => {
  const app = '/repo/frontend/apps/web/src';
  const nm = '/repo/frontend/node_modules';
  const withModules = (item: Rollup.OutputChunk, moduleIds: string[], css: string[] = []) =>
    ({ ...item, moduleIds, viteMetadata: { importedCss: new Set(css), importedAssets: new Set() } }) as Rollup.OutputChunk;
  const css = (fileName: string, text: string) =>
    ({ type: 'asset', fileName, source: text }) as unknown as Rollup.OutputAsset;
  // The start-up files of the shared bundle, then the explore page and the map page, which both
  // load the map component with import(); the map component imports the library, whose worker is
  // a file of its own with the code both share. The profile page belongs to neither path.
  const visited = {
    ...bundle,
    'assets/main-1.js': withModules(bundle['assets/main-1.js'] as Rollup.OutputChunk, [`${app}/main.tsx`], ['assets/main-1.css']),
    'assets/App-1.js': {
      ...withModules(bundle['assets/App-1.js'] as Rollup.OutputChunk, [`${app}/App.tsx`]),
      dynamicImports: ['assets/MapPage-1.js', 'assets/PublicExplorePage-1.js', 'assets/ProfilePage-1.js'],
    },
    'assets/MapPage-1.js': {
      ...withModules(chunk('assets/MapPage-1.js', ['assets/places-1.js'], ['assets/NearbySpotsMap-1.js']), [
        `${app}/pages/MapPage.tsx`,
      ], ['assets/MapPage-1.css']),
    },
    'assets/PublicExplorePage-1.js': withModules(
      chunk('assets/PublicExplorePage-1.js', ['assets/places-1.js'], ['assets/NearbySpotsMap-1.js']),
      ['C:\\repo\\frontend\\apps\\web\\src\\pages\\PublicExplorePage.tsx'],
    ),
    'assets/places-1.js': withModules(chunk('assets/places-1.js'), [`${app}/components/map/PlaceSearch.tsx`]),
    'assets/NearbySpotsMap-1.js': withModules(chunk('assets/NearbySpotsMap-1.js', ['assets/maplibre-1.js']), [
      `${app}/components/map/NearbySpotsMap.tsx`,
    ], ['assets/maplibre-1.css']),
    'assets/maplibre-1.js': withModules(chunk('assets/maplibre-1.js', ['assets/maplibre-shared-1.js']), [
      `${nm}/maplibre-gl/dist/maplibre-gl.mjs`,
    ]),
    'assets/maplibre-shared-1.js': withModules(chunk('assets/maplibre-shared-1.js'), [`${nm}/maplibre-gl/dist/maplibre-gl-shared.mjs`]),
    'assets/maplibre-gl-worker-1.js': withModules(chunk('assets/maplibre-gl-worker-1.js', ['assets/maplibre-shared-1.js']), [
      `${nm}/.pnpm/maplibre-gl@6.4.1/node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs`,
    ]),
    'assets/ProfilePage-1.js': withModules(chunk('assets/ProfilePage-1.js'), [`${app}/pages/ProfilePage.tsx`], ['assets/ProfilePage-1.css']),
    'assets/main-1.css': css('assets/main-1.css', 'body{margin:0}'),
    'assets/MapPage-1.css': css('assets/MapPage-1.css', '.map{inset:0}'),
    'assets/maplibre-1.css': css('assets/maplibre-1.css', '.maplibregl-map{overflow:hidden}'),
    'assets/ProfilePage-1.css': css('assets/ProfilePage-1.css', '.profile{gap:1rem}'),
  } as Rollup.OutputBundle;
  const startUp = ['assets/App-1.js', 'assets/i18n-1.js', 'assets/lib-vendor-1.js', 'assets/main-1.js', 'assets/react-vendor-1.js'];
  const map = [
    'assets/NearbySpotsMap-1.js',
    'assets/maplibre-1.css',
    'assets/maplibre-1.js',
    'assets/maplibre-gl-worker-1.js',
    'assets/maplibre-shared-1.js',
    'assets/places-1.js',
  ];
  const path = (key: string) => VISITOR_PATHS.find((candidate) => candidate.key === key)!;

  it('counts the start-up files, the chunks of the path with their static imports, and their stylesheets', () => {
    expect(visitorPathFiles(visited, facade, path('signedInMapGzip').roots).sort()).toEqual(
      [...startUp, 'assets/main-1.css', ...map, 'assets/MapPage-1.css', 'assets/MapPage-1.js'].sort(),
    );
    expect(visitorPathFiles(visited, facade, path('signedOutExploreGzip').roots).sort()).toEqual(
      [...startUp, 'assets/main-1.css', ...map, 'assets/PublicExplorePage-1.js'].sort(),
    );
  });

  it('is written into the app page, without the start-up files, for the sign-in page to fetch ahead (PF-8)', () => {
    const { handler } = bootAssetsPlugin('unread.json').transformIndexHtml as unknown as {
      handler: (html: string, context: object) => HtmlTagDescriptor[];
    };
    const templatesOf = (page: string) =>
      handler('', { bundle: visited, chunk: facade, path: page }).filter(({ tag }) => tag === 'template');

    const [template, ...more] = templatesOf('/index.html');
    expect(more).toEqual([]);
    // Inside a template the browser asks for none of them until the page takes them out.
    expect(template!.attrs).toEqual({ id: 'parkio-map-files' });
    const files = (template!.children as HtmlTagDescriptor[]).map(({ attrs }) => attrs!);
    expect(files.map(({ href }) => href).sort()).toEqual(
      [...map, 'assets/MapPage-1.css', 'assets/MapPage-1.js'].map((file) => `/${file}`).sort(),
    );
    // `crossorigin` as the imports of the page have it: the browser's cache answers them then.
    expect(files.filter(({ rel, crossorigin }) => rel !== 'prefetch' || crossorigin !== true)).toEqual([]);
    for (const { as, href } of files) expect([href, as]).toEqual([href, /\.css$/.test(String(href)) ? 'style' : 'script']);
    // Whoever comes from Explore has the map already.
    expect(templatesOf('/explore/index.html')).toEqual([]);
  });

  it('measures each path in gzip bytes, JavaScript and stylesheets together, and reports them with the budget', () => {
    const gzip = (fileName: string) => {
      const item = visited[fileName]!;
      return gzipSync(item.type === 'chunk' ? item.code : item.source, { level: 9 }).byteLength;
    };
    const sum = (files: string[]) => files.reduce((total, fileName) => total + gzip(fileName), 0);
    const measured = measureVisitorPaths(visited, facade);

    expect(measured).toEqual({
      signedOutExploreGzip: sum(visitorPathFiles(visited, facade, path('signedOutExploreGzip').roots)),
      signedInMapGzip: sum(visitorPathFiles(visited, facade, path('signedInMapGzip').roots)),
    });
    expect(measured.signedInMapGzip).toBeGreaterThan(measured.signedOutExploreGzip);
    expect(measureBundle(visited, facade)).toMatchObject(measured);
  });

  it('counts the assistant for the map page only in a build that turns it on, and finds it on the path of one that does not', () => {
    const assistant = `${app}/features/smart-parking-assistant/MapAssistant.tsx`;
    const withAssistant = {
      ...visited,
      'assets/MapAssistant-1.js': withModules(chunk('assets/MapAssistant-1.js', ['assets/places-1.js']), [assistant]),
    } as Rollup.OutputBundle;
    const map = (env: Record<string, unknown>) =>
      visitorPathsOf(env).find((candidate) => candidate.key === 'signedInMapGzip')!.roots;
    const on = { VITE_SMART_PARKING_ASSISTANT_ENABLED: 'true' };
    const off = { VITE_SMART_PARKING_ASSISTANT_ENABLED: 'false' };

    expect(visitorPathFiles(withAssistant, facade, map(on))).toContain('assets/MapAssistant-1.js');
    expect(visitorPathFiles(withAssistant, facade, map(off))).not.toContain('assets/MapAssistant-1.js');
    expect(measureBundle(withAssistant, facade, visitorPathsOf(on)).signedInMapGzip).toBeGreaterThan(
      measureBundle(withAssistant, facade, visitorPathsOf(off)).signedInMapGzip,
    );
    expect(visitorPathsOf({})).toBe(VISITOR_PATHS);

    expect(assistantModulesOnPaths(withAssistant, facade)).toEqual([]);
    const page = withAssistant['assets/MapPage-1.js'] as Rollup.OutputChunk;
    const imported = { ...withAssistant, 'assets/MapPage-1.js': { ...page, imports: [...page.imports, 'assets/MapAssistant-1.js'] } };
    expect(assistantModulesOnPaths(imported as Rollup.OutputBundle, facade)).toEqual([assistant]);
  });

  it('names a path root that matches no module of a build', () => {
    const modules = Object.values(visited).flatMap((item) => (item.type === 'chunk' ? item.moduleIds ?? [] : []));
    const roots = VISITOR_PATHS.flatMap(({ roots: pathRoots }) => pathRoots);
    const renamed = modules.filter((id) => !id.endsWith('/pages/MapPage.tsx'));

    expect(unmatchedRules(modules, roots)).toEqual([]);
    expect(unmatchedRules(renamed, roots).map(String)).toEqual([String(/\/src\/pages\/MapPage\.tsx$/)]);
  });

  it('keeps each path budget under the unchanged start-up and total limits', () => {
    const budget = JSON.parse(readFileSync(resolve(__dirname, '../bundle-budget.json'), 'utf8')) as BundleBudget;

    expect(budget).toMatchObject({ bootJsGzip: 310_000, totalJsGzip: 850_000 });
    for (const { key } of VISITOR_PATHS) {
      expect(budget[key]).toBeGreaterThan(budget.bootJsGzip);
      expect(budget[key]).toBeLessThan(budget.totalJsGzip);
    }
    expect(VISITOR_PATHS.map(({ key }) => key)).toEqual(['signedOutExploreGzip', 'signedInMapGzip']);
  });
});
