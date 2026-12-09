import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import tailwindConfig from '../../tailwind.config.js';

/**
 * A class name the theme does not define generates no CSS and no build error, so the element
 * silently takes its parent's size. Every type-scale and elevation name used in the web app and
 * the shared UI package must exist in the Tailwind theme.
 */
const SOURCE_ROOTS = [resolve(__dirname, '..'), resolve(__dirname, '../../../../packages/ui/src')];
const TYPE_SCALE_CLASS = /(?<![\w-])text-((?:display|headline|title|body|label)-[a-z0-9-]+)(?![\w-])/g;
const ELEVATION_CLASS = /(?<![\w-])shadow-(elevation-[a-z0-9-]+)(?![\w-])/g;

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

function usages(pattern: RegExp): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const root of SOURCE_ROOTS) {
    for (const file of sourceFiles(root)) {
      for (const match of readFileSync(file, 'utf8').matchAll(pattern)) {
        const sites = found.get(match[1]) ?? [];
        sites.push(relative(resolve(__dirname, '../../../..'), file));
        found.set(match[1], sites);
      }
    }
  }
  return found;
}

const theme = tailwindConfig.theme.extend;

describe('Tailwind theme tokens', () => {
  it('defines every type-scale class the app uses', () => {
    const missing = [...usages(TYPE_SCALE_CLASS)].filter(([name]) => !(name in theme.fontSize));
    expect(missing).toEqual([]);
  });

  it('defines every elevation shadow the app uses', () => {
    const missing = [...usages(ELEVATION_CLASS)].filter(([name]) => !(name in theme.boxShadow));
    expect(missing).toEqual([]);
  });
});
