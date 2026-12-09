import type { Plugin } from 'vite';
import { STAFF_ONLY, modulePath } from './bootAssets';

/** A route page file: `SomethingPage.tsx`, `SomethingPage.part.tsx`. */
const PAGE_FILE = /Page(\.[\w-]+)*\.tsx?$/;

/**
 * The staff-only modules that are not route pages: helpers, dialogs, the staff shell, catalogues.
 *
 * Rollup folds a chunk under `experimentalMinChunkSize` into a neighbour, a start-up chunk
 * included, when the move runs no side effect earlier than before. A small helper shared by two
 * staff pages is free of side effects, so it could be folded into a start-up chunk, and every
 * visitor would download it. Marking these modules `no-treeshake` makes Rollup count them as
 * having side effects: their chunks are then folded only into chunks that always load with them
 * (a staff page), never into the start-up files. The cost: their unused exports are kept, and a
 * chunk of them that used to be folded stays a file of its own.
 *
 * The pages themselves are left alone. Marked too, they could no longer take in small helpers they
 * share with other pages, and those would be folded into the start-up files instead (about 0.9 kB
 * more start-up code on api in December 2026). A staff page is larger than the folding limit, and
 * the start-up guard (PROTECTED_ON_DEMAND) refuses the build if one is ever folded.
 *
 * Manual chunks are also left out of the folding, but a manual chunk takes in the static imports
 * of its modules, shared start-up code included, which would make the start-up files import a
 * staff chunk.
 */
export function isStaffPart(id: string): boolean {
  const path = modulePath(id);
  return !PAGE_FILE.test(path) && STAFF_ONLY.some((rule) => rule.test(path));
}

export function staffOnDemandPlugin(): Plugin {
  return {
    name: 'parkio-staff-on-demand',
    apply: 'build',
    transform(_code, id) {
      return isStaffPart(id) ? { moduleSideEffects: 'no-treeshake' } : null;
    },
  };
}
