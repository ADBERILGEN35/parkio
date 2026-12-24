// Rollup is the bundler Vite builds with; the workspace installs it hoisted (nodeLinker: hoisted).
import { rollup, type OutputChunk, type Plugin } from 'rollup';
import { describe, expect, it } from 'vitest';
import { PROTECTED_ON_DEMAND, STAFF_ONLY, staticImportsOutOfGroup } from '../vite-plugins/bootAssets';
import {
  authPagesFilePlugin,
  authPagesFileProblem,
  isAuthPagesFile,
  isSignedInPart,
  isStaffOnly,
  staffOnDemandPlugin,
} from '../vite-plugins/staffOnDemand';

const ROOT = '/repo/frontend/apps/web';

/** A page of about `size` characters: Rollup merges a small shared chunk into the cheapest page. */
const page = (name: string, imports: string, body: string, filler: string, size: number) =>
  [imports, `export default function ${name}() {`, `  return ${body} + '${filler.repeat(size)}';`, `}`].join('\n');

/**
 * A start-up entry that loads two staff pages and two public pages on demand. The staff pages
 * share a small helper; all four share a small badge.
 */
const SOURCES: Record<string, string> = {
  [`${ROOT}/src/main.ts`]: [
    `import { shell } from './shell';`,
    `shell();`,
    `export const audit = () => import('./pages/admin/AdminAuditPage');`,
    `export const user = () => import('./pages/admin/AdminUserDetailPage');`,
    `export const map = () => import('./pages/MapPage');`,
    `export const profile = () => import('./pages/ProfilePage');`,
  ].join('\n'),
  [`${ROOT}/src/shell.ts`]: `export function shell() { document.title = 'Parkio'; }`,
  [`${ROOT}/src/components/Badge.ts`]: `export function badge(tone) { return '<b class=' + tone + '>'; }`,
  [`${ROOT}/src/pages/admin/adminPageHelpers.ts`]:
    `export function auditLabel(value) { return 'audit:' + value; }`,
  [`${ROOT}/src/pages/admin/AdminAuditPage.ts`]: page(
    'AdminAuditPage',
    `import { auditLabel } from './adminPageHelpers'; import { badge } from '../../components/Badge';`,
    `auditLabel('page') + badge('neutral')`,
    'a',
    3200,
  ),
  [`${ROOT}/src/pages/admin/AdminUserDetailPage.ts`]: page(
    'AdminUserDetailPage',
    `import { auditLabel } from './adminPageHelpers'; import { badge } from '../../components/Badge';`,
    `auditLabel('user') + badge('danger')`,
    'b',
    3200,
  ),
  [`${ROOT}/src/pages/MapPage.ts`]: page(
    'MapPage',
    `import { badge } from '../components/Badge';`,
    `badge('success')`,
    'c',
    9000,
  ),
  [`${ROOT}/src/pages/ProfilePage.ts`]: page(
    'ProfilePage',
    `import { badge } from '../components/Badge';`,
    `badge('primary')`,
    'd',
    9000,
  ),
};

const inMemory: Plugin = {
  name: 'in-memory',
  resolveId(source, importer) {
    if (!importer) return source;
    const base = importer.slice(0, importer.lastIndexOf('/'));
    return `${new URL(source, `file://${base}/`).pathname}.ts`;
  },
  load(id) {
    return SOURCES[id] ?? null;
  },
};

async function build(plugins: Plugin[]): Promise<OutputChunk[]> {
  const bundle = await rollup({ input: `${ROOT}/src/main.ts`, plugins: [inMemory, ...plugins] });
  const { output } = await bundle.generate({ format: 'es', experimentalMinChunkSize: 3000 });
  await bundle.close();
  return output.filter((file): file is OutputChunk => file.type === 'chunk');
}

/** The modules of the entry chunk and the chunks it imports statically: what loads at start-up. */
function startUpModules(chunks: OutputChunk[]): string[] {
  const byName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  const startUp = new Set(chunks.filter((chunk) => chunk.isEntry).map((chunk) => chunk.fileName));
  for (const fileName of startUp) {
    for (const imported of byName.get(fileName)?.imports ?? []) startUp.add(imported);
  }
  return [...startUp]
    .flatMap((fileName) => byName.get(fileName)?.moduleIds ?? [])
    .map((id) => id.slice(ROOT.length))
    .sort();
}

const staffCrossings = (chunks: OutputChunk[]) =>
  staticImportsOutOfGroup(Object.fromEntries(chunks.map((chunk) => [chunk.fileName, chunk]))).map(
    ({ importer, module }) => `${importer.replace(/-[\w-]+\.js$/, '')} -> ${module.slice(ROOT.length)}`,
  );

describe('staff-only code and the small-chunk merging', () => {
  it('lets Rollup put staff code in front of every visitor without the plugin', async () => {
    const chunks = await build([]);
    // The helper shared by two staff pages goes into the start-up files ...
    expect(startUpModules(chunks)).toContain('/src/pages/admin/adminPageHelpers.ts');
    // ... and the badge shared with public pages into a staff page, which they then import.
    expect(staffCrossings(chunks).length).toBeGreaterThan(0);
  });

  it('keeps staff code on the staff routes with the plugin', async () => {
    const chunks = await build([staffOnDemandPlugin() as Plugin]);

    // The shared badge may go to the start-up files instead (the accepted cost); no staff code does.
    expect(startUpModules(chunks).filter((id) => isStaffOnly(`${ROOT}${id}`))).toEqual([]);
    expect(startUpModules(chunks)).toEqual(expect.arrayContaining(['/src/main.ts', '/src/shell.ts']));
    expect(staffCrossings(chunks)).toEqual([]);
  });

  it('marks the staff code, and only it, as not tree-shaken', () => {
    const transform = staffOnDemandPlugin().transform as (code: string, id: string) => unknown;
    expect(transform('', `${ROOT}/src/pages/admin/adminPageHelpers.ts`)).toEqual({
      moduleSideEffects: 'no-treeshake',
    });
    expect(transform('', `${ROOT}/src/components/moderation/DecisionSummary.tsx`)).toBeNull();
  });

  it('keeps the file of the sign-in pages out of the merging, so no other page loads it', async () => {
    const entry = `${ROOT}/src/start.ts`;
    const auth = `${ROOT}/src/pages/authPages.ts`;
    const sources: Record<string, string> = {
      [entry]: `export const auth = () => import('./pages/authPages'); export const profile = () => import('./pages/ProfilePage');`,
      [auth]: `import { badge } from '../components/Badge'; export const LoginPage = () => badge('primary') + '${'e'.repeat(3200)}';`,
    };
    const exportsOfAuthPages = async (plugins: Plugin[]) => {
      const local: Plugin = { name: 'auth-sources', load: (id) => sources[id] ?? null };
      const bundle = await rollup({ input: entry, plugins: [local, inMemory, ...plugins] });
      const { output } = await bundle.generate({ format: 'es', experimentalMinChunkSize: 3000 });
      await bundle.close();
      const chunks = output.filter((file): file is OutputChunk => file.type === 'chunk');
      const file = chunks.find((chunk) => chunk.moduleIds.includes(auth))!;
      return { names: file.exports, importers: chunks.filter((chunk) => chunk.imports.includes(file.fileName)).length };
    };

    expect((await exportsOfAuthPages([])).importers).toBeGreaterThan(0);
    expect(await exportsOfAuthPages([staffOnDemandPlugin() as Plugin])).toEqual({ names: ['LoginPage'], importers: 0 });
    // The build itself stops when that is lost, or when the file was renamed and the mark matches nothing.
    await expect(exportsOfAuthPages([authPagesFilePlugin() as Plugin])).rejects.toThrow('imports the sign-in pages');
    await expect(
      exportsOfAuthPages([staffOnDemandPlugin() as Plugin, authPagesFilePlugin() as Plugin]),
    ).resolves.toMatchObject({ importers: 0 });
    const file = (exports: string[]) =>
      authPagesFileProblem({
        'a.js': { type: 'chunk', fileName: 'a.js', moduleIds: ['C:/app/src/pages/authPages.ts'], imports: [], exports },
      } as unknown as Parameters<typeof authPagesFileProblem>[0]);
    expect(file(['P', 'a'])).toContain('does not export its pages under their names');
    expect(file(['LoginPage'])).toBeNull();
    await expect(build([authPagesFilePlugin() as Plugin])).rejects.toThrow('no file holds src/pages/authPages.ts');
    expect(isAuthPagesFile('C:\\repo\\frontend\\apps\\web\\src\\pages\\authPages.ts')).toBe(true);
    expect(isAuthPagesFile(`${ROOT}/src/pages/LoginPage.tsx`)).toBe(false);
  });

  it('keeps a small part of the pages behind the sign-in off the signed-out Explore page', async () => {
    const entry = `${ROOT}/src/start.ts`;
    const panel = `${ROOT}/src/components/parking/InlineConfirmPanel.tsx`;
    const explore = `${ROOT}/src/pages/PublicExplorePage.ts`;
    const withPanel = `import { panel } from '${panel}';`;
    const withLink = `import { mapsLink } from '../lib/mapsLink';`;
    const sources: Record<string, string> = {
      [entry]: ['PublicExplorePage', 'MapPage', 'MySpotsPage']
        .map((name) => `export const load${name} = () => import('./pages/${name}');`)
        .join('\n'),
      [`${ROOT}/src/lib/mapsLink.ts`]: `export const mapsLink = (place) => place + '${'l'.repeat(600)}';`,
      [panel]: `export const panel = (title) => title + '${'p'.repeat(2500)}';`,
      [explore]: page('PublicExplorePage', withLink, `mapsLink('a')`, 'e', 9000),
      [`${ROOT}/src/pages/MapPage.ts`]: page('MapPage', withLink + withPanel, `mapsLink('b') + panel('c')`, 'm', 9000),
      [`${ROOT}/src/pages/MySpotsPage.ts`]: page('MySpotsPage', withPanel, `panel('d')`, 's', 9000),
    };
    const loadedByExplore = async (plugins: Plugin[]) => {
      const local: Plugin = {
        name: 'explore-sources',
        resolveId: (id) => (id === panel ? id : null),
        load: (id) => sources[id] ?? null,
      };
      const bundle = await rollup({ input: entry, plugins: [local, inMemory, ...plugins] });
      const { output } = await bundle.generate({ format: 'es', experimentalMinChunkSize: 3000 });
      await bundle.close();
      const chunks = output.filter((file): file is OutputChunk => file.type === 'chunk');
      const files = new Set([chunks.find((chunk) => chunk.moduleIds.includes(explore))!.fileName]);
      for (const name of files) {
        for (const imported of chunks.find((chunk) => chunk.fileName === name)!.imports) files.add(imported);
      }
      return chunks.filter((chunk) => files.has(chunk.fileName)).flatMap((chunk) => chunk.moduleIds);
    };

    // A piece that Explore shares with the map is folded into the panel's file ...
    expect(await loadedByExplore([])).toContain(panel);
    // ... unless the panel is marked.
    expect(await loadedByExplore([staffOnDemandPlugin() as Plugin])).not.toContain(panel);
    expect(isSignedInPart('C:\\repo\\frontend\\packages\\validation\\src\\quick-actions.ts')).toBe(true);
    expect(isSignedInPart(`${ROOT}/src/components/ConfirmDialog.tsx`)).toBe(true);
    expect(isSignedInPart(`${ROOT}/src/components/parking/ParkHereStartControl.tsx`)).toBe(false);
  });

  it('recognises the staff code by path, Windows ids and query suffixes included', () => {
    for (const id of [
      `${ROOT}/src/pages/admin/adminPageHelpers.ts`,
      `${ROOT}/src/pages/admin/AdminSystemPage.tsx`,
      'C:\\repo\\frontend\\apps\\web\\src\\pages\\admin\\AdminConfirmDialog.tsx',
      `${ROOT}/src/pages/admin/AdminShell.tsx?v=1`,
      `${ROOT}/src/pages/ModerationPage.tsx`,
      `${ROOT}/src/pages/AnalyticsPage.parts.tsx`,
      `${ROOT}/src/i18n/catalogues/staff.ts`,
      `${ROOT}/src/i18n/locales/tr/admin.json`,
      `${ROOT}/src/i18n/locales/en/moderation.json`,
    ]) {
      expect(isStaffOnly(id), id).toBe(true);
    }
    for (const id of [
      `${ROOT}/src/pages/MapPage.tsx`,
      `${ROOT}/src/components/moderation/DecisionSummary.tsx`,
      `${ROOT}/src/i18n/catalogues/en.ts`,
      `${ROOT}/src/i18n/locales/tr/common.json`,
      '/repo/frontend/node_modules/maplibre-gl/dist/maplibre-gl.js',
    ]) {
      expect(isStaffOnly(id), id).toBe(false);
    }
  });

  it('keeps every staff rule in the protected start-up set', () => {
    for (const rule of STAFF_ONLY) {
      expect(PROTECTED_ON_DEMAND).toContain(rule);
    }
  });
});
