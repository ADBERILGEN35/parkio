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

/** Every class a rule of the stylesheet names, outside at-rule preludes and comments. */
function stylesheetClasses(css: string): string[] {
  const classes = new Set<string>();
  for (const [, prelude] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)) {
    if (prelude.trim().startsWith('@')) continue;
    for (const [, name] of prelude.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) classes.add(name);
  }
  return [...classes];
}

describe('stylesheet rules', () => {
  /**
   * WX-19: Tailwind drops the utilities that no file names, but not every rule written here: the
   * landing page's rules shipped to every visitor long after the page was gone. Every class the
   * stylesheet styles must be named in the app or the shared UI package, or its rule goes.
   */
  it('styles no class that nothing in the app names (WX-19)', () => {
    const sources = [
      ...SOURCE_ROOTS.flatMap(sourceFiles),
      resolve(__dirname, '../../index.html'),
      resolve(__dirname, '../../explore/index.html'),
    ]
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    const unnamed = stylesheetClasses(CSS).filter(
      (name) => !new RegExp(`(?<![\\w-])${name}(?![\\w-])`).test(sources),
    );
    expect(unnamed).toEqual([]);
  });

  /**
   * WX-18: the icon font is a static subset of Material Symbols at weight 400 with no variation
   * axes (src/assets/icon-font/README.md), so a FILL, weight or optical-size setting draws nothing
   * different. A filled icon needs filled glyphs in the font, not a setting.
   */
  it('asks the static icon font for no variation axis (WX-18)', () => {
    const iconRules = [...CSS.matchAll(/\.material-symbols-outlined[^{]*\{([^}]*)\}/g)];
    expect(iconRules.length).toBeGreaterThan(0);
    for (const [rule, body] of iconRules) {
      expect(body, rule).not.toMatch(/font-variation-settings/);
    }
    expect(stylesheetClasses(CSS)).not.toContain('filled');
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
