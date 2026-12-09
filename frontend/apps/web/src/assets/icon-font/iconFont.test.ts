import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  iconNamesInSource,
  ligatureNames,
  readWoff,
  readWoff2,
  subsetIconFont,
  writeWoff2,
} from '../../../scripts/icon-font/subset';
import committedNames from './icon-names.json';

const appRoot = path.resolve(__dirname, '../../..');
const require = createRequire(path.join(appRoot, 'package.json'));
const fullFont = readWoff(
  readFileSync(
    require.resolve('@fontsource/material-symbols-outlined/files/material-symbols-outlined-latin-400-normal.woff'),
  ),
);
const fullFontNames = new Set(ligatureNames(fullFont).keys());
const sourceRoots = [path.join(appRoot, 'src'), path.join(appRoot, '../../packages/ui/src')];
const REBUILD = 'run `node scripts/icon-font/build-icon-font.ts` in frontend/apps/web';

function sourceFiles(root: string): string[] {
  if (statSync(root).isDirectory()) {
    return readdirSync(root).flatMap((entry) => sourceFiles(path.join(root, entry)));
  }
  return /\.tsx?$/.test(root) && !/\.test\.tsx?$/.test(root) ? [root] : [];
}

describe('icon font subset', () => {
  it('is what the build script makes from icon-names.json and the installed package', () => {
    const rebuilt = writeWoff2(subsetIconFont(fullFont, committedNames));
    const committed = readFileSync(path.join(__dirname, 'material-symbols-subset.woff2'));
    expect(rebuilt.equals(committed), REBUILD).toBe(true);
  });

  it('draws exactly the names in icon-names.json', () => {
    const font = readWoff2(readFileSync(path.join(__dirname, 'material-symbols-subset.woff2')));
    expect([...ligatureNames(font).keys()].sort()).toEqual(committedNames);
  });

  it('draws every icon name the source spells', () => {
    const missing = iconNamesInSource(sourceRoots, fullFontNames).filter(
      (name) => !committedNames.includes(name),
    );
    expect(missing, `icons missing from the subset; ${REBUILD}`).toEqual([]);
  });

  it('finds the names that reach <Icon name> through variables and ternaries', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'icon-scan-'));
    try {
      writeFileSync(
        path.join(directory, 'Example.tsx'),
        [
          "const kind = { icon: 'garage' } as const;",
          'export const a = (open: boolean) => <Icon name={open ? "local_parking" : kind.icon} />;',
          "export const label = 'not_an_icon_name';",
        ].join('\n'),
      );
      writeFileSync(path.join(directory, 'Example.test.tsx'), "const ignored = 'bookmark';");
      expect(iconNamesInSource([directory], fullFontNames)).toEqual(['garage', 'local_parking']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('is never given an icon name built at run time, which the scan cannot see', () => {
    const offenders = sourceRoots
      .flatMap(sourceFiles)
      .filter((file) => /<Icon\b[^>]*\bname=\{`[^`]*\$\{/.test(readFileSync(file, 'utf8')));
    expect(offenders, 'spell icon names as string literals').toEqual([]);
  });
});
