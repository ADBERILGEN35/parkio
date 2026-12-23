import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DESKTOP_QUERY } from '@/lib/useMediaQuery';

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
const config = (
  (await import(/* @vite-ignore */ configUrl)) as {
    default: {
      theme: { screens: Record<string, string>; extend: ThemeExtension };
      plugins: Array<(api: { addVariant: (name: string, query: string) => void }) => void>;
    };
  }
).default;
const theme = config.theme.extend;

/** A size at the browser's normal text size, in px: a rem is 16 px there. `min()` gives its first value. */
function sizeInPx(size: string): number {
  const [, value, unit] = /^(?:min\()?([\d.]+)(rem|px)/.exec(size) ?? [];
  if (!value) throw new Error(`No size in ${size}`);
  return Number(value) * (unit === 'rem' ? 16 : 1);
}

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
        ? parseFloat(options.lineHeight) / sizeInPx(size)
        : Number(options.lineHeight);
      return sizeInPx(size) < 14 && line < 1.21;
    });
    expect(tooTight.map(([name]) => name)).toEqual([]);
  });

  it('defines every elevation shadow the app uses', () => {
    const missing = [...usages(ELEVATION_CLASS)].filter(([name]) => !(name in theme.boxShadow));
    expect(missing).toEqual([]);
  });
});

/**
 * A reader who sets a larger text size in the browser changes the root font size (WCAG 1.4.4): only
 * sizes in rem follow it. The widths where the layout changes count in rem too, so a window whose text
 * is twice as large gets the layout of one half as wide, as it does when the page is zoomed (LK-8).
 */
describe('text follows the text size of the browser', () => {
  it('gives every type-scale token in rem', () => {
    const fixed = Object.entries(theme.fontSize).filter(
      ([, value]) => !/^(min\()?[\d.]+rem/.test((value as [string])[0]),
    );
    expect(fixed.map(([name]) => name)).toEqual([]);
  });

  it('sets no text size in px in the app or the shared UI package', () => {
    // `text-[min(1.25rem,28px)]` is fine: it follows the text size up to a bound.
    const classes = [...usages(/(?<![\w-])(text-\[[\d.]+px\])/g)];
    const styles = [...usages(/(?<![\w-])(font-?[sS]ize: ?['"]?[\d.]+px)/g)];
    expect([...classes, ...styles]).toEqual([]);
  });

  it('changes the layout at the same widths in the classes, the stylesheet and the code', () => {
    expect(Object.values(config.theme.screens).filter((width) => !width.endsWith('rem'))).toEqual([]);
    expect(DESKTOP_QUERY).toBe(`(min-width: ${config.theme.screens.md})`);
    const queries = [...CSS.matchAll(/@media \((?:min|max)-(?:width|height): ([^)]+)\)/g)].map((m) => m[1]);
    expect(queries).toContain(config.theme.screens.md);
    expect(queries.filter((width) => !width!.endsWith('rem'))).toEqual([]);
    const inCode = [...usages(/(\((?:min|max)-(?:width|height): [\d.]+px\))/g)];
    expect(inCode).toEqual([]);
  });

  it('keeps `tight:` for a phone with enlarged text: no window from 320 px gets it at the normal size', () => {
    const variants = new Map<string, string>();
    for (const plugin of config.plugins) plugin({ addVariant: (name, query) => variants.set(name, query) });
    const [, width] = /^@media \(max-width: ([\d.]+)rem\)$/.exec(variants.get('tight') ?? '') ?? [];
    expect(Number(width) * 16).toBeLessThan(320);
    // A 390 px phone at 125 % is 19.5 rem wide.
    expect(Number(width)).toBeGreaterThan(19.5);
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

/**
 * What shows where a field is needs 3:1 (WCAG 1.4.11). The hairline of 40 % of `outline-variant` had 1.2:1 on the
 * page, whose own colour is the fill of the field (AY-4). markup-rules.test.ts keeps every field on this token.
 */
describe('the edge of a field', () => {
  it.each(['surface-container-lowest', 'surface', 'surface-container-low', 'surface-container', 'surface-container-high'])(
    'reaches 3:1 on %s',
    (surface) => {
      expect(contrast(token('control-border'), token(surface))).toBeGreaterThanOrEqual(3);
    },
  );
});

/**
 * The focused control has to stand out from what is around it (WCAG 2.4.7, 1.4.11). Nothing measures that in the
 * browser suite: it takes any change of the picture as a focus indicator, however pale, and axe has no rule for it.
 */
describe('focus indicators', () => {
  const FOCUS = String.raw`(?<![\w-])(?:(?:peer|group)-)?focus(?:-visible|-within)?:(?:[\w-]+:)*`;

  it('are drawn in a full colour (AY-3)', () => {
    // At 30 % of its colour a ring had 1.5 to 2 : 1 on every surface, and the browser's own outline is taken away.
    const faded = usages(new RegExp(`(${FOCUS}(?:ring|outline|border)-[a-z-]+/[\\w.[\\]%]+)`, 'g'));
    expect([...faded]).toEqual([]);
  });

  it('use colours that reach 3:1 on every surface', () => {
    const named = [...usages(new RegExp(`${FOCUS}ring-([a-z-]+)(?![\\w/-])`, 'g')).keys()];
    const colours = named.filter((name) => new RegExp(`--color-${name}:`).test(CSS));
    expect(colours).toContain('primary');
    const surfaces = [...CSS.matchAll(/--color-(surface(?:-container(?:-[a-z]+)?)?): \d/g)].map((match) => match[1]!);
    expect(surfaces.length).toBeGreaterThanOrEqual(6);
    const weak = colours.flatMap((colour) =>
      surfaces
        .filter((surface) => contrast(token(colour), token(surface)) < 3)
        .map((surface) => `${colour} on ${surface}`),
    );
    expect(weak).toEqual([]);
  });
});
