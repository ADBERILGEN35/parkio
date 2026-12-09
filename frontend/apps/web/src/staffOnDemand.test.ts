// Rollup is the bundler Vite builds with; the workspace installs it hoisted (nodeLinker: hoisted).
import { rollup, type Plugin } from 'rollup';
import { describe, expect, it } from 'vitest';
import { PROTECTED_ON_DEMAND, STAFF_ONLY } from '../vite-plugins/bootAssets';
import { isStaffPart, staffOnDemandPlugin } from '../vite-plugins/staffOnDemand';

const ROOT = '/repo/frontend/apps/web';

/** A start-up entry that loads two staff pages on demand; both pages share one small helper. */
const SOURCES: Record<string, string> = {
  [`${ROOT}/src/main.ts`]: [
    `import { shell } from './shell';`,
    `shell();`,
    `export const audit = () => import('./pages/admin/AdminAuditPage');`,
    `export const user = () => import('./pages/admin/AdminUserDetailPage');`,
  ].join('\n'),
  [`${ROOT}/src/shell.ts`]: `export function shell() { document.title = 'Parkio'; }`,
  [`${ROOT}/src/pages/admin/adminPageHelpers.ts`]:
    `export function auditLabel(value) { return 'audit:' + value; }`,
  [`${ROOT}/src/pages/admin/AdminAuditPage.ts`]: [
    `import { auditLabel } from './adminPageHelpers';`,
    `export default function AdminAuditPage() {`,
    `  return auditLabel('page') + '${'a'.repeat(4000)}';`,
    `}`,
  ].join('\n'),
  [`${ROOT}/src/pages/admin/AdminUserDetailPage.ts`]: [
    `import { auditLabel } from './adminPageHelpers';`,
    `export default function AdminUserDetailPage() {`,
    `  return auditLabel('user') + '${'b'.repeat(4000)}';`,
    `}`,
  ].join('\n'),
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

/** The modules of the entry chunk and the chunks it imports statically: what loads at start-up. */
async function startUpModules(plugins: Plugin[]): Promise<string[]> {
  const bundle = await rollup({ input: `${ROOT}/src/main.ts`, plugins: [inMemory, ...plugins] });
  const { output } = await bundle.generate({ format: 'es', experimentalMinChunkSize: 3000 });
  await bundle.close();
  const chunks = new Map(
    output.flatMap((file) => (file.type === 'chunk' ? [[file.fileName, file] as const] : [])),
  );
  const startUp = new Set(
    output.filter((file) => file.type === 'chunk' && file.isEntry).map((file) => file.fileName),
  );
  for (const fileName of startUp) {
    for (const imported of chunks.get(fileName)?.imports ?? []) startUp.add(imported);
  }
  return [...startUp]
    .flatMap((fileName) => Object.keys(chunks.get(fileName)?.modules ?? {}))
    .map((id) => id.slice(ROOT.length))
    .sort();
}

describe('staff-only code and the small-chunk folding', () => {
  it('lets Rollup fold staff code shared by two staff pages into the start-up files', async () => {
    expect(await startUpModules([])).toContain('/src/pages/admin/adminPageHelpers.ts');
  });

  it('keeps the shared staff helper out of the start-up files with the plugin', async () => {
    expect(await startUpModules([staffOnDemandPlugin() as Plugin])).toEqual([
      '/src/main.ts',
      '/src/shell.ts',
    ]);
  });

  it('marks the staff parts, and only them, as not tree-shaken', () => {
    const transform = staffOnDemandPlugin().transform as (code: string, id: string) => unknown;
    expect(transform('', `${ROOT}/src/pages/admin/adminPageHelpers.ts`)).toEqual({
      moduleSideEffects: 'no-treeshake',
    });
    expect(transform('', `${ROOT}/src/components/moderation/DecisionSummary.tsx`)).toBeNull();
  });

  it('recognises the staff parts by path, Windows ids and query suffixes included', () => {
    for (const id of [
      `${ROOT}/src/pages/admin/adminPageHelpers.ts`,
      'C:\\repo\\frontend\\apps\\web\\src\\pages\\admin\\AdminConfirmDialog.tsx',
      `${ROOT}/src/pages/admin/AdminShell.tsx?v=1`,
      `${ROOT}/src/i18n/catalogues/staff.ts`,
      `${ROOT}/src/i18n/locales/tr/admin.json`,
      `${ROOT}/src/i18n/locales/en/moderation.json`,
    ]) {
      expect(isStaffPart(id), id).toBe(true);
    }
    for (const id of [
      `${ROOT}/src/pages/MapPage.tsx`,
      // Staff pages stay foldable targets for helpers they share with other pages.
      `${ROOT}/src/pages/admin/AdminAuditPage.tsx`,
      `${ROOT}/src/pages/ModerationPage.tsx`,
      `${ROOT}/src/pages/AnalyticsPage.parts.tsx`,
      `${ROOT}/src/components/moderation/DecisionSummary.tsx`,
      `${ROOT}/src/i18n/catalogues/en.ts`,
      `${ROOT}/src/i18n/locales/tr/common.json`,
      '/repo/frontend/node_modules/maplibre-gl/dist/maplibre-gl.js',
    ]) {
      expect(isStaffPart(id), id).toBe(false);
    }
  });

  it('keeps every staff rule in the protected start-up set', () => {
    for (const rule of STAFF_ONLY) {
      expect(PROTECTED_ON_DEMAND).toContain(rule);
    }
  });
});
