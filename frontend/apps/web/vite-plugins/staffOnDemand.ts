import type { Plugin } from 'vite';
import { STAFF_ONLY, modulePath } from './bootAssets';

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

export function staffOnDemandPlugin(): Plugin {
  return {
    name: 'parkio-staff-on-demand',
    apply: 'build',
    transform(_code, id) {
      return isStaffOnly(id) || isAuthPagesFile(id) ? { moduleSideEffects: 'no-treeshake' } : null;
    },
  };
}
