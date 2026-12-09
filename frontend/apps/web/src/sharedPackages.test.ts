import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isSharedPackageSource } from '../vite-plugins/sharedPackages';

const workspace = path.resolve('workspace');
const root = path.join(workspace, 'packages');
// Module ids use forward slashes on every platform.
const id = (...parts: string[]) => path.join(workspace, ...parts).split(path.sep).join('/');

describe('shared package sources', () => {
  it('matches the TypeScript source of a workspace package, wherever the workspace is checked out', () => {
    expect(isSharedPackageSource(id('packages/validation/src/contracts/parking.ts'), root)).toBe(true);
    expect(isSharedPackageSource(id('packages/ui/src/components/Skeleton.tsx'), root)).toBe(true);
    expect(isSharedPackageSource(`${id('packages/types/src/index.ts')}?v=1`, root)).toBe(true);
  });

  it('leaves the app, dependencies, stylesheets and package files outside src alone', () => {
    expect(isSharedPackageSource(id('apps/web/src/main.tsx'), root)).toBe(false);
    expect(isSharedPackageSource(id('node_modules/zod/v3/types.js'), root)).toBe(false);
    expect(isSharedPackageSource(id('packages/ui/src/styles.css'), root)).toBe(false);
    expect(isSharedPackageSource(id('packages/ui/vite.config.ts'), root)).toBe(false);
    expect(isSharedPackageSource(id('packages-extra/x/src/a.ts'), root)).toBe(false);
  });
});
