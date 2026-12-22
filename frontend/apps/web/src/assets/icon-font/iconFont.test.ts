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
  withoutComments,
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

  it('leaves out names that only appear in comments', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'icon-scan-'));
    try {
      writeFileSync(
        path.join(directory, 'Commented.tsx'),
        [
          "// The old badge used 'bookmark'.",
          "export const a = 'garage'; // was 'delete'",
          "/* 'settings' and",
          "   'search' were dropped */ export const b = 'local_parking';",
          '/** Shows the `"menu"` icon. */',
          "export const c = 'map'; /* 'close' */ export const d = 'home';",
        ].join('\r\n'),
      );
      expect(iconNamesInSource([directory], fullFontNames)).toEqual(['garage', 'home', 'local_parking', 'map']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('leaves out the event a listener is for, and only there', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'icon-scan-'));
    try {
      writeFileSync(
        path.join(directory, 'Listener.ts'),
        [
          "window.addEventListener('storage', () => show('garage'));",
          "window.removeEventListener(\n  'close', stop);",
          "export const icons = ['map', 'search']; notifyEventListener('home');",
        ].join('\n'),
      );
      expect(iconNamesInSource([directory], fullFontNames)).toEqual(['garage', 'home', 'map', 'search']);
      writeFileSync(path.join(directory, 'Icon.tsx'), "export const icon = 'storage';");
      expect(iconNamesInSource([directory], fullFontNames)).toContain('storage');
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps every literal after a // or /* inside a string, a template or an expression in a template', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'icon-scan-'));
    try {
      writeFileSync(
        path.join(directory, 'Strings.tsx'),
        [
          "export const url = 'https://example.test//a'; export const a = 'garage';",
          'export const glob = "src/**/*.ts"; export const b = "local_parking";',
          "export const t = `https://example.test/${open ? 'map' : `x//${'home'}`}`; export const c = 'search';",
          "export const q = 'it\\'s //'; export const d = 'close';",
          "export const o = `${{ k: 'menu' }.k}`; // 'delete'",
        ].join('\n'),
      );
      expect(iconNamesInSource([directory], fullFontNames)).toEqual([
        'close',
        'garage',
        'home',
        'local_parking',
        'map',
        'menu',
        'search',
      ]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps the literals after a // in a regular expression literal or in JSX text', () => {
    const directory = mkdtempSync(path.join(tmpdir(), 'icon-scan-'));
    try {
      writeFileSync(
        path.join(directory, 'Literals.tsx'),
        [
          "export const slashes = /\\/\\//g; export const a = 'garage';",
          "export const quote = /['\"]/; export const b = 'local_parking'; // 'delete'",
          "export const p = <p>Read https://example.test // or call</p>; export const c = 'map';",
          "export const q = <p>// not a comment {'home'}</p>;",
        ].join('\n'),
      );
      expect(iconNamesInSource([directory], fullFontNames)).toEqual(['garage', 'home', 'local_parking', 'map']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps the source layout when it blanks comments', () => {
    const source = "a // x\r\nb /* y\nz */ c '//' `/*`";
    const cleaned = withoutComments(source);
    expect(cleaned).toHaveLength(source.length);
    expect(cleaned).toBe("a     \r\nb     \n     c '//' `/*`");
  });

  it('is never given an icon name built at run time, which the scan cannot see', () => {
    const offenders = sourceRoots
      .flatMap(sourceFiles)
      .filter((file) => /<Icon\b[^>]*\bname=\{`[^`]*\$\{/.test(readFileSync(file, 'utf8')));
    expect(offenders, 'spell icon names as string literals').toEqual([]);
  });
});
