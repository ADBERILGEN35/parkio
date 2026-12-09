import path from 'node:path';

/**
 * Whether a module is TypeScript source of a workspace package (`<packagesRoot>/<name>/src/**`).
 * Those modules only declare constants, types, functions, components and schemas; none relies on
 * running for its side effect, so the build may drop the ones nothing imports.
 */
export function isSharedPackageSource(id: string, packagesRoot: string): boolean {
  const relative = path.relative(packagesRoot, id.split('?')[0]);
  return (
    !relative.startsWith('..') &&
    !path.isAbsolute(relative) &&
    /^[^\\/]+[\\/]src[\\/].*\.tsx?$/.test(relative)
  );
}
