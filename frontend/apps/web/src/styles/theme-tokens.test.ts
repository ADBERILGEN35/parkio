import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(resolve(__dirname, './index.css'), 'utf8');

/** A colour token from the light theme in index.css, as its RGB triplet. */
function token(name: string): [number, number, number] {
  const match = new RegExp(`--color-${name}:\\s*(\\d+) (\\d+) (\\d+);`).exec(CSS);
  if (!match) throw new Error(`No colour token --color-${name}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const luminance = (rgb: [number, number, number]) => {
    const [r, g, bl] = rgb.map((v) => {
      const c = v / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

/**
 * A class name the theme does not define generates no CSS and no build error, so the element
 * silently takes its parent's size. Every type-scale and elevation name used in the web app and
 * the shared UI package must exist in the Tailwind theme.
 *
 * Only literal `text-<scale>-*` and `shadow-elevation-*` names are checked: class names built at
 * runtime and other `shadow-*` names are not covered.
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

interface ThemeExtension {
  fontSize: Record<string, unknown>;
  boxShadow: Record<string, unknown>;
}
// The config is plain JavaScript without type declarations; a computed specifier keeps it untyped.
const configUrl = pathToFileURL(resolve(__dirname, '../../tailwind.config.js')).href;
const theme = ((await import(/* @vite-ignore */ configUrl)) as { default: { theme: { extend: ThemeExtension } } })
  .default.theme.extend;

describe('Tailwind theme tokens', () => {
  it('defines every type-scale class the app uses', () => {
    const missing = [...usages(TYPE_SCALE_CLASS)].filter(([name]) => !(name in theme.fontSize));
    expect(missing).toEqual([]);
  });

  // Inter's ascender to descender is 1.21 em. A smaller line clips g, y, p, ç and ş wherever the
  // text is truncated (overflow hidden), as the 12 and 11 px labels were (E2E-WE-34).
  it('gives every small type-scale token (under 14 px) a line that holds the glyph box', () => {
    const tooTight = Object.entries(theme.fontSize).filter(([, value]) => {
      const [size, options] = value as [string, { lineHeight: string }];
      const line = options.lineHeight.endsWith('px')
        ? parseFloat(options.lineHeight) / parseFloat(size)
        : Number(options.lineHeight);
      return parseFloat(size) < 14 && line < 1.21;
    });
    expect(tooTight.map(([name]) => name)).toEqual([]);
  });

  it('defines every elevation shadow the app uses', () => {
    const missing = [...usages(ELEVATION_CLASS)].filter(([name]) => !(name in theme.boxShadow));
    expect(missing).toEqual([]);
  });
});

/** Tokens the app uses for text, on the surfaces that text sits on (WCAG 1.4.3, 4.5:1). */
describe('text colour tokens', () => {
  it.each([
    ['outline', 'surface-container-lowest'],
    ['outline', 'surface'],
    ['outline', 'surface-container-low'],
    ['outline', 'surface-container'],
    ['on-surface-variant', 'surface-container'],
  ])('%s on %s reaches 4.5:1', (text, surface) => {
    expect(contrast(token(text), token(surface))).toBeGreaterThanOrEqual(4.5);
  });
});
