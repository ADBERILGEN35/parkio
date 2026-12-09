import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { characterSet, readWoff2 } from '../scripts/icon-font/subset';
import { PRELOADED_FONT } from '../vite-plugins/bootAssets';

// The config is plain JavaScript without type declarations; a computed specifier keeps it untyped.
const configUrl = pathToFileURL(resolve(__dirname, '../tailwind.config.js')).href;
const textFonts = (
  (await import(/* @vite-ignore */ configUrl)) as {
    default: { theme: { extend: { fontFamily: { sans: string[] } } } };
  }
).default.theme.extend.fontFamily.sans;

const css = readFileSync(resolve(__dirname, './styles/index.css'), 'utf8');
const fontFaces = [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(([, body]) => body);
const family = (face: string) => /font-family:\s*'([^']+)'/.exec(face)?.[1];

function unicodeRange(face: string): (code: number) => boolean {
  const ranges = (/unicode-range:([^;]*);/.exec(face)?.[1] ?? 'U+0-10FFFF').split(',').map((part) => {
    const [from, to = from] = part.trim().slice(2).split('-');
    return [parseInt(from, 16), parseInt(to, 16)] as const;
  });
  return (code) => ranges.some(([from, to]) => code >= from && code <= to);
}

describe('self-hosted fonts', () => {
  it('index.html does not load Google Fonts CDN', () => {
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
    expect(html).not.toMatch(/fonts\.googleapis\.com/);
    expect(html).not.toMatch(/fonts\.gstatic\.com/);
  });

  it('declares the first family of the text font stack', () => {
    const [first] = textFonts;
    const declared = fontFaces.filter((face) => `"${family(face)}"` === first);
    expect(declared).toHaveLength(3);
    expect(declared.join()).toContain('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2');
    expect(declared.join()).toContain('@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2');
    for (const face of declared) expect(face).toMatch(/font-display:\s*swap/);
  });

  it('paints every Turkish letter from the preloaded Inter files', () => {
    const require = createRequire(import.meta.url);
    const covered = new Set<number>();
    for (const face of fontFaces.filter((body) => family(body) === 'Inter Variable')) {
      const src = /url\('([^']+)'\)/.exec(face)![1];
      // The built file name is `assets/<base name>-<hash>.woff2`.
      const base = src.split('/').pop()!.replace(/\.woff2$/, '');
      if (!PRELOADED_FONT.test(`assets/${base}-hash.woff2`)) continue;
      const file = src.startsWith('.') ? resolve(__dirname, 'styles', src) : require.resolve(src);
      const inRange = unicodeRange(face);
      for (const code of characterSet(readWoff2(readFileSync(file)))) if (inRange(code)) covered.add(code);
    }
    const alphabet = 'abcçdefgğhıijklmnoöprsştuüvyzâîûABCÇDEFGĞHIİJKLMNOÖPRSŞTUÜVYZÂÎÛ';
    expect([...alphabet].filter((letter) => !covered.has(letter.codePointAt(0)!)).join('')).toBe('');
  });

  it('loads the icon subset without ever showing icon names as text', () => {
    const icons = fontFaces.filter((face) => family(face) === 'Material Symbols Outlined');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toContain('../assets/icon-font/material-symbols-subset.woff2');
    expect(icons[0]).toMatch(/font-display:\s*block/);
    expect(css).not.toContain('@fontsource/material-symbols-outlined');
  });
});
