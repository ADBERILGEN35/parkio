import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import type { HtmlTagDescriptor, Logger, Plugin, Rollup } from 'vite';

type OutputBundle = Rollup.OutputBundle;
type OutputChunk = Rollup.OutputChunk;

/**
 * The limits in bundle-budget.json, in bytes (gzip level 9 for JavaScript and CSS) except
 * bootFiles. They sit a little above the current output: raise one only together with the change
 * that needs it, in the same pull request. D-F3: `bootJsGzip` (310,000) and `totalJsGzip`
 * (850,000) are not raised; room comes from trimming. The two path budgets ({@link VISITOR_PATHS})
 * sit between them.
 */
export interface BundleBudget {
  readonly bootJsGzip: number;
  readonly bootFiles: number;
  readonly totalJsGzip: number;
  readonly largestJsGzip: number;
  readonly cssGzip: number;
  readonly bootFontBytes: number;
  readonly signedOutExploreGzip: number;
  readonly signedInMapGzip: number;
}

export type BundleMeasurement = { -readonly [K in keyof BundleBudget]: number };

/** The fonts the first screen needs: Inter's Latin, Latin Extended and Turkish parts and the icon subset. */
export const BOOT_FONT = /^assets\/(inter-(latin|latin-ext|tr)-wght-normal|material-symbols-subset)-[\w-]+\.woff2$/;

/**
 * The fonts the entry HTML preloads: the icons, Inter's Latin part and the five Turkish letters
 * that only Latin Extended has. Latin Extended itself (85 kB) is left to the stylesheet:
 * preloaded too, it held back the start-up scripts by about 0.4 s on a slow phone connection.
 */
export const PRELOADED_FONT = /^assets\/(inter-(latin|tr)-wght-normal|material-symbols-subset)-[\w-]+\.woff2$/;

const isChunk = (item: OutputBundle[string] | undefined): item is OutputChunk => item?.type === 'chunk';

/**
 * Every chunk the app loads before it renders: the static imports of the HTML entry (main.tsx
 * among them), and the modules those import dynamically, which main.tsx awaits during start-up,
 * with their static imports. Route pages are dynamic imports one level further, so they stay out.
 */
export function bootChunks(bundle: OutputBundle, entry: OutputChunk): OutputChunk[] {
  const boot = new Map<string, OutputChunk>();
  const add = (fileName: string) => {
    const chunk = bundle[fileName];
    if (!isChunk(chunk) || boot.has(fileName)) return;
    boot.set(fileName, chunk);
    chunk.imports.forEach(add);
  };
  // The HTML entry's own chunk is an empty facade that Vite drops from the output.
  entry.imports.forEach(add);
  [...boot.values()].flatMap((chunk) => chunk.dynamicImports).forEach(add);
  return [...boot.values()];
}

export interface ModuleImports {
  readonly importedIds: readonly string[];
  readonly dynamicallyImportedIds: readonly string[];
}

/**
 * Modules that are loaded only on demand (route pages, their sub-modules, catalogues) but ended up
 * inside a start-up chunk, for example because a small chunk was folded into one.
 *
 * A module belongs in the start-up files when the module graph reaches it from the HTML entry the
 * way the start-up files are counted ({@link bootChunks}): through static imports from the entry's
 * scripts, plus the modules those import dynamically (main.tsx awaits them) and their static
 * imports. Every other module in a start-up chunk is reported, whether its only importers are
 * dynamic (a lazy page) or static importers that are themselves on demand (a page's sub-module).
 */
export function lazyModulesInBoot(
  bundle: OutputBundle,
  entry: OutputChunk,
  moduleInfo: (moduleId: string) => ModuleImports | null,
): string[] {
  const reached = new Set<string>();
  const reachStatically = (roots: Iterable<string>) => {
    const queue = [...roots];
    while (queue.length > 0) {
      const id = queue.pop()!;
      if (reached.has(id)) continue;
      reached.add(id);
      queue.push(...(moduleInfo(id)?.importedIds ?? []));
    }
  };
  const entryModule = entry.facadeModuleId ? moduleInfo(entry.facadeModuleId) : null;
  reachStatically(entryModule ? [entry.facadeModuleId!] : entry.moduleIds);
  const startUpScripts = [...reached];
  reachStatically(startUpScripts.flatMap((id) => moduleInfo(id)?.dynamicallyImportedIds ?? []));
  return bootChunks(bundle, entry).flatMap((chunk) => chunk.moduleIds.filter((id) => !reached.has(id)));
}

/**
 * The modules of {@link lazyModulesInBoot} that something loads with `import()`: route pages, lazy
 * components such as the maps and dialogs, the on-demand catalogues and API clients (WX-26). Each
 * `import()` is a boundary drawn on purpose; folded into a start-up chunk (Rollup's small-chunk
 * merging does that to a small one that runs no side effect), the module loads with every start-up
 * and its `import()` only resolves at once. The build refuses them. The other folded modules, small
 * helpers that came along with a lazy page, stay allowed and are reported.
 */
export function lazyEntriesInBoot(
  bundle: OutputBundle,
  folded: readonly string[],
  moduleInfo: (moduleId: string) => ModuleImports | null,
): string[] {
  const loadedOnDemand = new Set(
    Object.values(bundle)
      .filter(isChunk)
      .flatMap((chunk) => chunk.moduleIds)
      .flatMap((id) => moduleInfo(id)?.dynamicallyImportedIds ?? []),
  );
  return folded.filter((id) => loadedOnDemand.has(id));
}

/**
 * The staff-only code: the staff catalogue and namespaces, and the staff pages with their parts.
 * Part of {@link PROTECTED_ON_DEMAND}; the build also keeps it out of small-chunk folding
 * (vite-plugins/staffOnDemand.ts).
 *
 * The rules go by path. Staff-only code placed elsewhere (say a helper in `src/features/admin/`)
 * is caught by neither the start-up guard nor that plugin: keep it under `src/pages/admin/`, or
 * add a rule for its folder here.
 */
export const STAFF_ONLY: readonly RegExp[] = [
  /\/src\/i18n\/catalogues\/staff\.ts$/,
  /\/src\/i18n\/locales\/[a-z-]+\/admin\.json$/,
  /\/src\/i18n\/locales\/[a-z-]+\/analytics\.json$/,
  /\/src\/i18n\/locales\/[a-z-]+\/moderation\.json$/,
  /\/src\/pages\/admin\//,
  /\/src\/pages\/ModerationPage(\.[\w-]+)*\.tsx?$/,
  /\/src\/pages\/AnalyticsPage(\.[\w-]+)*\.tsx?$/,
];

/** The English catalogue: Turkish is the default language, English loads when chosen. */
export const ENGLISH_CATALOGUE: readonly RegExp[] = [
  /\/src\/i18n\/catalogues\/en\.ts$/,
  /\/src\/i18n\/locales\/en\//,
];

/**
 * Small parts of pages behind the sign-in that the build keeps out of small-chunk folding as well
 * (vite-plugins/staffOnDemand.ts). Rollup folded the first two and the last into files of the signed-out
 * Explore page, and a piece of that page into the file of the third: every visitor downloaded them.
 */
export const SIGNED_IN_PARTS: readonly RegExp[] = [
  /\/src\/components\/parking\/InlineConfirmPanel\.tsx$/,
  /\/src\/components\/ConfirmDialog\.tsx$/,
  /\/packages\/validation\/src\/quick-actions\.ts$/,
  /\/src\/components\/product\/SpotDirectionsButton\.tsx$/,
];

/**
 * The on-demand code that must never load at start-up, by path: the English catalogue (Turkish is
 * the default language), the staff catalogues, staff pages and their parts (most people are not
 * staff), and the map library (no start-up screen shows a map).
 *
 * Other on-demand modules may end up in a start-up file: Rollup folds small chunks (under
 * `experimentalMinChunkSize`) into a neighbour, a start-up chunk included, when a lazy page shares
 * a small helper with code that is loaded anyway. That costs a few hundred bytes of start-up
 * weight, which the `bootJsGzip` budget limits; it is reported in the build log, not refused. A
 * module that is itself loaded with `import()` is refused wherever it is ({@link lazyEntriesInBoot}).
 *
 * `components/moderation/` is not in the list: it is the shared display of moderation decisions,
 * which a user's own spot shows too (`components/product/SpotRejectionPanel.tsx`). The staff pages
 * that use it are protected by their own rules.
 */
export const PROTECTED_ON_DEMAND: readonly RegExp[] = [
  ...ENGLISH_CATALOGUE,
  ...STAFF_ONLY,
  /\/node_modules\/maplibre-gl\//,
  /\/node_modules\/react-map-gl\//,
  /\/node_modules\/@vis\.gl\/react-maplibre\//,
];

/**
 * Code that no start-up file may hold, however it gets there (WX-28): the API clients that
 * `src/app/sdk.ts` loads on their first call, for staff pages (moderation, admin, analytics) and for
 * the suspended account's appeal. Unlike {@link PROTECTED_ON_DEMAND}, which looks only at on-demand
 * modules folded into a start-up chunk, this also refuses them when a start-up module imports them
 * statically again. One rule per file, so that a renamed file fails the build (PATH_RULES).
 *
 * It checks where their code is placed, not when it runs: a call of one of these clients during
 * start-up would load their chunk for every visitor, with the build still green. sdk.ts says so
 * where the clients are composed.
 */
export const NEVER_AT_START_UP: readonly RegExp[] = [
  /\/packages\/api-client\/src\/moderation\.ts$/,
  /\/packages\/api-client\/src\/admin\.ts$/,
  /\/packages\/api-client\/src\/analytics\.ts$/,
  /\/packages\/api-client\/src\/appeal\.ts$/,
];

/** The modules of the start-up files ({@link bootChunks}) that {@link NEVER_AT_START_UP} refuses. */
export function neverAtStartUpModulesInBoot(
  bundle: OutputBundle,
  entry: OutputChunk,
  rules: readonly RegExp[] = NEVER_AT_START_UP,
): string[] {
  return bootChunks(bundle, entry)
    .flatMap((chunk) => chunk.moduleIds)
    .filter((id) => rules.some((rule) => rule.test(modulePath(id))));
}

/**
 * Code that may reach a chunk through a static import only from a chunk of its own kind: staff
 * code from staff code, the English catalogue from itself. Anything else imports it with
 * `import()`, so it loads on the routes (or with the language) that need it. A static import from
 * a public page (a page that takes one small shared component out of a staff page's chunk, after
 * Rollup merged that component into it) would make every visitor of that page download staff
 * code, though no start-up file holds it.
 *
 * The map library is not a group: the map components' chunks (NearbySpotsMap, MapPicker) import
 * it statically, and those are loaded with `import()`. Its rule is the start-up one
 * (PROTECTED_ON_DEMAND).
 */
export const STATIC_IMPORT_GROUPS: readonly { name: string; rules: readonly RegExp[] }[] = [
  { name: 'staff-only', rules: STAFF_ONLY },
  { name: 'English catalogue', rules: ENGLISH_CATALOGUE },
];

export interface StaticImportViolation {
  group: string;
  /** The chunk with code of the group. */
  chunk: string;
  /** A module of the group in it. */
  module: string;
  /** The chunk that imports it statically and holds no code of the group. */
  importer: string;
}

/** Static imports of a chunk with code of a group by a chunk without code of that group. */
export function staticImportsOutOfGroup(
  bundle: OutputBundle,
  groups: readonly { name: string; rules: readonly RegExp[] }[] = STATIC_IMPORT_GROUPS,
): StaticImportViolation[] {
  const chunks = Object.values(bundle).filter(isChunk);
  const violations: StaticImportViolation[] = [];
  for (const group of groups) {
    const ofGroup = (id: string) => group.rules.some((rule) => rule.test(modulePath(id)));
    for (const target of chunks) {
      const module = target.moduleIds.find(ofGroup);
      if (!module) continue;
      for (const importer of chunks) {
        if (importer.imports.includes(target.fileName) && !importer.moduleIds.some(ofGroup)) {
          violations.push({ group: group.name, chunk: target.fileName, module, importer: importer.fileName });
        }
      }
    }
  }
  return violations;
}

/** A route page module: `<Name>Page.tsx` anywhere under `src/pages/`. */
export const PAGE_MODULE = /\/src\/pages\/(?:[\w-]+\/)*[A-Z]\w*Page\.tsx$/;

export interface PageMixViolation {
  group: string;
  /** The chunk that holds code of the group and a page of another kind. */
  chunk: string;
  /** A module of the group in it. */
  module: string;
  /** The page module of another kind in the same chunk. */
  page: string;
}

/**
 * Chunks that hold code of a group together with a page that is not of the group. A public page
 * that imports a staff-only module statically gets it in its own chunk, which no static import
 * crosses ({@link staticImportsOutOfGroup} sees nothing): every visitor of that page downloads
 * staff code.
 */
export function groupCodeWithOtherPages(
  bundle: OutputBundle,
  groups: readonly { name: string; rules: readonly RegExp[] }[] = STATIC_IMPORT_GROUPS,
): PageMixViolation[] {
  const violations: PageMixViolation[] = [];
  for (const group of groups) {
    const ofGroup = (id: string) => group.rules.some((rule) => rule.test(modulePath(id)));
    for (const target of Object.values(bundle).filter(isChunk)) {
      const module = target.moduleIds.find(ofGroup);
      if (!module) continue;
      for (const page of target.moduleIds) {
        if (PAGE_MODULE.test(modulePath(page)) && !ofGroup(page)) {
          violations.push({ group: group.name, chunk: target.fileName, module, page });
        }
      }
    }
  }
  return violations;
}

/** A module id as the rules read it: forward slashes, without a `?query` suffix. */
export function modulePath(id: string): string {
  return id.replace(/\\/g, '/').replace(/\?.*$/, '');
}

/** The on-demand modules in the start-up files that {@link PROTECTED_ON_DEMAND} keeps out. */
export function protectedModulesInBoot(
  folded: readonly string[],
  rules: readonly RegExp[] = PROTECTED_ON_DEMAND,
): string[] {
  return folded.filter((id) => rules.some((rule) => rule.test(modulePath(id))));
}

/**
 * The smart parking assistant, which the map page loads at once in a build that turns it on, and never
 * otherwise. Like {@link STAFF_ONLY}, the second list goes by path: assistant code placed elsewhere,
 * such as its data hooks, is not found.
 */
const ASSISTANT_ON_THE_MAP = /\/src\/features\/smart-parking-assistant\/MapAssistant\.tsx$/;
const ASSISTANT_CODE: readonly RegExp[] = [
  /\/src\/features\/smart-parking-assistant\//,
  /\/src\/lib\/assistantUrlState\.ts$/,
];

/**
 * Every path rule a build check relies on: the protected on-demand code, the parts kept out of the
 * folding, the code never at start-up, the page pattern of the page-chunk check and the assistant, whose
 * file every build has. A rule that matches nothing (a file or folder renamed) would turn its check off.
 */
export const PATH_RULES: readonly RegExp[] = [
  ...PROTECTED_ON_DEMAND,
  ...SIGNED_IN_PARTS,
  ...NEVER_AT_START_UP,
  PAGE_MODULE,
  ASSISTANT_ON_THE_MAP,
  ...ASSISTANT_CODE,
];

/**
 * The rules that match no module of a whole build: after a rename, a protected file would
 * otherwise drop out of the set without anyone noticing.
 */
export function unmatchedRules(
  moduleIds: Iterable<string>,
  rules: readonly RegExp[] = PATH_RULES,
): RegExp[] {
  const paths = [...moduleIds].map(modulePath);
  return rules.filter((rule) => !paths.some((path) => rule.test(path)));
}

/** Each folded module with its rendered size in its start-up chunk (bytes before compression). */
export function foldedModuleSizes(bundle: OutputBundle, folded: readonly string[]) {
  const sizes = new Map<string, number>();
  for (const chunk of Object.values(bundle).filter(isChunk)) {
    for (const id of folded) {
      const rendered = chunk.modules?.[id]?.renderedLength;
      if (rendered !== undefined) sizes.set(id, (sizes.get(id) ?? 0) + rendered);
    }
  }
  return folded.map((id) => ({ id, bytes: sizes.get(id) ?? 0 }));
}

const gzipSize = (content: string | Uint8Array) => gzipSync(content, { level: 9 }).byteLength;

export type VisitorPathKey = 'signedOutExploreGzip' | 'signedInMapGzip';

export interface VisitorPath {
  readonly key: VisitorPathKey;
  readonly description: string;
  /** The modules the path loads besides the start-up files, the ones it loads with import() at once included. */
  readonly roots: readonly RegExp[];
}

const MAP_ON_A_PAGE: readonly RegExp[] = [
  /\/src\/components\/map\/NearbySpotsMap\.tsx$/,
  // The map's worker, a file of its own (vite-plugins/mapWorker.ts).
  /\/node_modules\/(?:.*\/)?maplibre-gl\/dist\/maplibre-gl-worker\.mjs$/,
];

/**
 * D-F3 (WX-37): what one visitor downloads on the two paths most visitors take, measured next to
 * the start-up and total limits, so that growth hidden inside the total is caught where people pay
 * for it. A signed-out visitor of `/` is sent on to public Explore, with its map; a signed-in one
 * lands on the map page. Fonts have their own budget (`bootFontBytes`).
 */
export const VISITOR_PATHS: readonly VisitorPath[] = [
  {
    key: 'signedOutExploreGzip',
    description: 'a signed-out visitor of / (public Explore and its map)',
    roots: [/\/src\/pages\/PublicExplorePage\.tsx$/, ...MAP_ON_A_PAGE],
  },
  {
    key: 'signedInMapGzip',
    description: 'a signed-in visitor of /map',
    roots: [/\/src\/pages\/MapPage\.tsx$/, ...MAP_ON_A_PAGE],
  },
];

/** The paths of a build with these VITE_ variables: {@link VISITOR_PATHS}, and the assistant where it is on. */
export function visitorPathsOf(env: Readonly<Record<string, unknown>>): readonly VisitorPath[] {
  if (env.VITE_SMART_PARKING_ASSISTANT_ENABLED !== 'true') return VISITOR_PATHS;
  return VISITOR_PATHS.map((path) =>
    path.key === 'signedInMapGzip' ? { ...path, roots: [...path.roots, ASSISTANT_ON_THE_MAP] } : path,
  );
}

/**
 * The assistant's modules that these paths download. In a build without the assistant there is none:
 * a static import would bring it back to every signed-in visitor, well inside the path's budget.
 */
export function assistantModulesOnPaths(
  bundle: OutputBundle,
  entry: OutputChunk,
  paths: readonly VisitorPath[] = VISITOR_PATHS,
): string[] {
  const files = new Set(paths.flatMap(({ roots }) => visitorPathFiles(bundle, entry, roots)));
  return [...files]
    .map((fileName) => bundle[fileName])
    .filter(isChunk)
    .flatMap((chunk) => (chunk.moduleIds ?? []).filter((id) => ASSISTANT_CODE.some((rule) => rule.test(modulePath(id)))));
}

/**
 * The files of one path: the start-up files ({@link bootChunks}), every chunk that holds one of
 * the path's modules, the chunks those import statically, and the stylesheets of all of them.
 */
export function visitorPathFiles(bundle: OutputBundle, entry: OutputChunk, roots: readonly RegExp[]): string[] {
  const chunks = new Set<string>();
  const add = (fileName: string) => {
    const chunk = bundle[fileName];
    if (!isChunk(chunk) || chunks.has(fileName)) return;
    chunks.add(fileName);
    chunk.imports.forEach(add);
  };
  bootChunks(bundle, entry).forEach((chunk) => add(chunk.fileName));
  for (const chunk of Object.values(bundle).filter(isChunk)) {
    if ((chunk.moduleIds ?? []).some((id) => roots.some((root) => root.test(modulePath(id))))) add(chunk.fileName);
  }
  const stylesheets = new Set<string>();
  for (const fileName of chunks) {
    (bundle[fileName] as OutputChunk).viteMetadata?.importedCss.forEach((css) => stylesheets.add(css));
  }
  return [...chunks, ...stylesheets];
}

/** Each path of {@link VISITOR_PATHS} in gzip bytes, JavaScript and stylesheets together. */
export function measureVisitorPaths(
  bundle: OutputBundle,
  entry: OutputChunk,
  paths: readonly VisitorPath[] = VISITOR_PATHS,
): Record<VisitorPathKey, number> {
  const size = (fileName: string) => {
    const item = bundle[fileName];
    if (!item) return 0;
    return gzipSize(item.type === 'chunk' ? item.code : item.source);
  };
  return Object.fromEntries(
    paths.map(({ key, roots }) => [key, visitorPathFiles(bundle, entry, roots).reduce((sum, file) => sum + size(file), 0)]),
  ) as Record<VisitorPathKey, number>;
}

export function measureBundle(
  bundle: OutputBundle,
  entry: OutputChunk,
  paths: readonly VisitorPath[] = VISITOR_PATHS,
): BundleMeasurement {
  const boot = bootChunks(bundle, entry);
  const assets = Object.values(bundle).filter((item) => item.type === 'asset');
  // A worker bundled by Vite (`?worker`) is emitted as an asset. The map's worker is a chunk
  // (vite-plugins/mapWorker.ts).
  const jsSizes = [
    ...Object.values(bundle).filter(isChunk).map((chunk) => gzipSize(chunk.code)),
    ...assets.filter((asset) => asset.fileName.endsWith('.js')).map((asset) => gzipSize(asset.source)),
  ];
  return {
    bootJsGzip: boot.reduce((sum, chunk) => sum + gzipSize(chunk.code), 0),
    bootFiles: boot.length,
    totalJsGzip: jsSizes.reduce((sum, size) => sum + size, 0),
    largestJsGzip: Math.max(0, ...jsSizes),
    cssGzip: assets
      .filter((asset) => asset.fileName.endsWith('.css'))
      .reduce((sum, asset) => sum + gzipSize(asset.source), 0),
    bootFontBytes: assets
      .filter((asset) => BOOT_FONT.test(asset.fileName))
      .reduce((sum, asset) => sum + Buffer.byteLength(asset.source), 0),
    ...measureVisitorPaths(bundle, entry, paths),
  };
}

export function budgetViolations(measured: BundleMeasurement, budget: BundleBudget): string[] {
  return (Object.keys(budget) as Array<keyof BundleBudget>)
    .filter((key) => measured[key] > budget[key])
    .map((key) => `${key}: ${measured[key]} > ${budget[key]}`);
}

/** The preload links for an entry HTML: every boot chunk and font, so none waits for another. */
export function bootPreloadTags(bundle: OutputBundle, entry: OutputChunk, base: string) {
  const modules = bootChunks(bundle, entry).map((chunk) => ({
      tag: 'link',
      attrs: { rel: 'modulepreload', crossorigin: true, href: `${base}${chunk.fileName}` },
      injectTo: 'head' as const,
    }));
  const fonts = Object.keys(bundle)
    .filter((fileName) => PRELOADED_FONT.test(fileName))
    .sort()
    .map((fileName) => ({
      tag: 'link',
      attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: `${base}${fileName}` },
      injectTo: 'head-prepend' as const,
    }));
  return [...fonts, ...modules];
}

/**
 * PF-8: links to everything that a signed-in visitor of /map needs besides the start-up files, in a
 * template, where the browser leaves them alone. The sign-in page takes them out while the visitor
 * types (src/pages/auth/useMapFilesAhead.ts): only the page's HTML names the files of its own build.
 */
export function mapFilesTemplate(
  bundle: OutputBundle,
  entry: OutputChunk,
  base: string,
  paths: readonly VisitorPath[] = VISITOR_PATHS,
): HtmlTagDescriptor {
  const startUp = new Set(visitorPathFiles(bundle, entry, []));
  const roots = paths.filter(({ key }) => key === 'signedInMapGzip').flatMap((path) => path.roots);
  return {
    tag: 'template',
    attrs: { id: 'parkio-map-files' },
    children: visitorPathFiles(bundle, entry, roots)
      .filter((fileName) => !startUp.has(fileName))
      .map((fileName) => ({
        tag: 'link',
        attrs: {
          rel: 'prefetch',
          as: fileName.endsWith('.css') ? 'style' : 'script',
          crossorigin: true,
          href: `${base}${fileName}`,
        },
      })),
    injectTo: 'head',
  };
}

/**
 * Gives each entry HTML the full list of what the first screen needs, and fails the build when
 * the output grows past bundle-budget.json.
 */
export function bootAssetsPlugin(budgetFile: string): Plugin {
  let base = '/';
  let logger: Logger | undefined;
  let entry: OutputChunk | undefined;
  let paths = VISITOR_PATHS;
  return {
    name: 'parkio-boot-assets',
    apply: 'build',
    configResolved(config) {
      base = config.base;
      logger = config.logger;
      paths = visitorPathsOf(config.env);
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, { bundle, chunk, path }) {
        if (!bundle || !chunk) return [];
        entry = chunk;
        // Vite links the entry's static imports itself; a duplicate link would fetch nothing new.
        const existing = new Set(chunk.imports.map((fileName) => `${base}${fileName}`));
        const boot = bootPreloadTags(bundle, chunk, base).filter((tag) => !existing.has(tag.attrs.href));
        // Not on the Explore page: whoever goes to the sign-in from there has the map already.
        return path === '/index.html' ? [...boot, mapFilesTemplate(bundle, chunk, base, paths)] : boot;
      },
    },
    generateBundle: {
      // After Vite's HTML plugin, whose transform above names the entry.
      order: 'post',
      handler(_options, bundle) {
        if (!entry) this.error('no entry HTML was processed');
        const budget = JSON.parse(readFileSync(budgetFile, 'utf8')) as BundleBudget;
        const measured = measureBundle(bundle, entry, paths);
        const folded = lazyModulesInBoot(bundle, entry, (id) => this.getModuleInfo(id));
        const foldedSizes = foldedModuleSizes(bundle, folded);
        const foldedBytes = foldedSizes.reduce((sum, { bytes }) => sum + bytes, 0);
        logger?.info(`bundle budget: ${JSON.stringify(measured)}`);
        // Allowed, but visible: start-up weight that grows here reaches bootJsGzip later.
        logger?.info(
          `on-demand modules folded into the start-up files: ${folded.length}, ` +
            `${foldedBytes} bytes before compression` +
            foldedSizes.map(({ id, bytes }) => `\n  ${bytes} ${id}`).join(''),
        );
        const violations = budgetViolations(measured, budget);
        if (violations.length > 0) {
          this.error(`bundle budget exceeded (${budgetFile}): ${violations.join('; ')}`);
        }
        const buildModules = Object.values(bundle)
          .filter(isChunk)
          .flatMap((chunk) => chunk.moduleIds);
        const stale = unmatchedRules(buildModules);
        if (stale.length > 0) {
          this.error(
            `path rules that match no module of this build: ${stale.map(String).join(', ')}. ` +
              'A protected file or a page was moved or renamed: update PROTECTED_ON_DEMAND, SIGNED_IN_PARTS, ' +
              'NEVER_AT_START_UP, PAGE_MODULE or the rules of the assistant in vite-plugins/bootAssets.ts.',
          );
        }
        const pathRoots = paths.flatMap(({ roots }) => roots);
        const unmatchedPathRoots = unmatchedRules(buildModules, pathRoots);
        if (unmatchedPathRoots.length > 0) {
          this.error(
            `visitor path modules that match no module of this build: ${unmatchedPathRoots.map(String).join(', ')}. ` +
              'A page or the map was moved or renamed: update VISITOR_PATHS in vite-plugins/bootAssets.ts, ' +
              'or the path budget measures less than the visitor downloads.',
          );
        }
        const assistant = paths === VISITOR_PATHS ? assistantModulesOnPaths(bundle, entry) : [];
        if (assistant.length > 0) {
          this.error(
            `the smart parking assistant is off, but a visitor's first page downloads it: ${assistant.join(', ')}. ` +
              'No file of these paths may import it statically: what the map needs of it belongs behind ' +
              'features/smart-parking-assistant/MapAssistant.tsx, which MapPage.tsx loads with import().',
          );
        }
        const refused = protectedModulesInBoot(folded);
        if (refused.length > 0) {
          this.error(
            `on-demand modules in the start-up files: ${refused.join(', ')}. These must load only ` +
              'when needed (PROTECTED_ON_DEMAND in vite-plugins/bootAssets.ts). Usually a start-up ' +
              'module imports one of them statically, or names it in manualChunks; import it with ' +
              'import() from the page that needs it.',
          );
        }
        const neverAtStartUp = neverAtStartUpModulesInBoot(bundle, entry);
        if (neverAtStartUp.length > 0) {
          this.error(
            `modules that load on first use are in the start-up files: ${neverAtStartUp.join(', ')}. ` +
              'src/app/sdk.ts loads these API clients on their first call (NEVER_AT_START_UP in ' +
              'vite-plugins/bootAssets.ts). Usually a start-up module imports one of their creators ' +
              'from @parkio/api-client again; take the client from the SDK instead. If none does, ' +
              'Rollup folded their small chunk into a start-up chunk: keep it out of the small-chunk merging.',
          );
        }
        // After the protected and the first-use checks, whose advice differs: that code must never
        // be imported statically.
        const lazyEntries = lazyEntriesInBoot(bundle, folded, (id) => this.getModuleInfo(id));
        if (lazyEntries.length > 0) {
          this.error(
            `modules loaded with import() are in the start-up files: ${lazyEntries.join(', ')}. ` +
              'Rollup folded their small chunks into a start-up chunk, so every visitor downloads them at ' +
              'start-up (WX-26, lazyEntriesInBoot in vite-plugins/bootAssets.ts). Import such a module ' +
              'statically if it is needed at start-up anyway; otherwise keep it out of the small-chunk ' +
              'merging, as vite-plugins/staffOnDemand.ts does for the staff code.',
          );
        }
        const crossings = staticImportsOutOfGroup(bundle);
        if (crossings.length > 0) {
          this.error(
            'on-demand code imported statically by chunks that are not of its kind:' +
              crossings
                .map(({ group, chunk, module, importer }) => `\n  ${importer} -> ${chunk} (${group}: ${module})`)
                .join('') +
              '\nEvery visitor of the importing pages downloads that code (STATIC_IMPORT_GROUPS in ' +
              'vite-plugins/bootAssets.ts). Usually Rollup merged a small shared module into the ' +
              'chunk; vite-plugins/staffOnDemand.ts keeps staff chunks out of that merge.',
          );
        }
        const mixed = groupCodeWithOtherPages(bundle);
        if (mixed.length > 0) {
          this.error(
            'on-demand code in the chunk of a page that is not of its kind:' +
              mixed.map(({ group, chunk, module, page }) => `\n  ${chunk}: ${page} with ${module} (${group})`).join('') +
              '\nThat page imports it statically, so every visitor of the page downloads it ' +
              '(STATIC_IMPORT_GROUPS in vite-plugins/bootAssets.ts). Import it with import(), or move ' +
              'what the page needs out of the staff code.',
          );
        }
      },
    },
  };
}
