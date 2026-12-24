import type { Plugin, Rollup } from 'vite';
import { SIGNED_IN_PARTS, STAFF_ONLY, modulePath } from './bootAssets';

type OutputBundle = Rollup.OutputBundle;
type OutputChunk = Rollup.OutputChunk;

/**
 * The staff-only modules: the staff pages, their helpers, dialogs and shell, the staff catalogue
 * and namespaces.
 *
 * Rollup merges a chunk under `experimentalMinChunkSize` into a neighbour when the move runs no
 * side effect earlier than before. Two ways that put staff code in front of every visitor:
 * - a small helper shared by two staff pages, being free of side effects, is merged into a
 *   start-up chunk;
 * - a small component shared by public pages is merged into a staff page's chunk, and every public
 *   page then imports that staff chunk statically (the status badge ended up in the staff system
 *   page's chunk this way).
 * Marking every staff module `no-treeshake` makes Rollup count it as having side effects. A staff
 * chunk is then merged only into chunks that always load with it, and no chunk is merged into a
 * staff chunk unless everything that loads it loads that staff chunk anyway. So staff code stays
 * on staff routes. The cost: unused exports of staff modules are kept, and small shared modules
 * that staff pages used to absorb go elsewhere, some into the start-up files.
 *
 * The build guard (STATIC_IMPORT_GROUPS in bootAssets.ts) refuses a build in which a chunk without
 * staff code imports a staff chunk statically.
 *
 * Manual chunks are also left out of the merging, but a manual chunk takes in the static imports
 * of its modules, shared start-up code included, which would make the start-up files import a
 * staff chunk.
 */
export function isStaffOnly(id: string): boolean {
  const path = modulePath(id);
  return STAFF_ONLY.some((rule) => rule.test(path));
}

/**
 * The sign-in pages (src/pages/authPages.ts). Without the mark a small component they share with the
 * profile page is merged into their file. The profile page would then load all of them, and the file's
 * exports would get short names, which a retry under a new address (src/lib/importAgain.ts) cannot read.
 */
export function isAuthPagesFile(id: string): boolean {
  return /\/src\/pages\/authPages\.ts$/.test(modulePath(id));
}

/** Whether a module is one of {@link SIGNED_IN_PARTS}, which stay off the signed-out Explore page. */
export function isSignedInPart(id: string): boolean {
  const path = modulePath(id);
  return SIGNED_IN_PARTS.some((rule) => rule.test(path));
}

/** What a retry of the sign-in file needs of the build, or null when the file has it. */
export function authPagesFileProblem(bundle: OutputBundle): string | null {
  const chunks = Object.values(bundle).filter((item): item is OutputChunk => item.type === 'chunk');
  const file = chunks.find((chunk) => chunk.moduleIds.some(isAuthPagesFile));
  if (!file) return 'no file holds src/pages/authPages.ts';
  const importer = chunks.find((chunk) => chunk.imports.includes(file.fileName));
  if (importer) return `${importer.fileName} imports the sign-in pages (${file.fileName}) statically`;
  if (!file.exports.includes('LoginPage')) return `${file.fileName} does not export its pages under their names`;
  return null;
}

/** Stops a build whose sign-in file could not be loaded again after a failure. */
export function authPagesFilePlugin(): Plugin {
  return {
    name: 'parkio-auth-pages-file',
    apply: 'build',
    generateBundle(_options, bundle) {
      const problem = authPagesFileProblem(bundle);
      if (problem) this.error(problem);
    },
  };
}

export function staffOnDemandPlugin(): Plugin {
  return {
    name: 'parkio-staff-on-demand',
    apply: 'build',
    transform(_code, id) {
      const apart = isStaffOnly(id) || isAuthPagesFile(id) || isSignedInPart(id);
      return apart ? { moduleSideEffects: 'no-treeshake' } : null;
    },
  };
}
