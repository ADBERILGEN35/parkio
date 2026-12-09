import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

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

describe('self-hosted fonts', () => {
  it('index.html does not load Google Fonts CDN', () => {
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
    expect(html).not.toMatch(/fonts\.googleapis\.com/);
    expect(html).not.toMatch(/fonts\.gstatic\.com/);
  });

  it('declares the first family of the text font stack', () => {
    const [first] = textFonts;
    const declared = fontFaces.filter((face) => `"${family(face)}"` === first);
    expect(declared).toHaveLength(2);
    expect(declared.join()).toContain('@fontsource-variable/inter/files/inter-latin-wght-normal.woff2');
    expect(declared.join()).toContain('@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2');
    for (const face of declared) expect(face).toMatch(/font-display:\s*swap/);
  });

  it('loads the icon subset without ever showing icon names as text', () => {
    const icons = fontFaces.filter((face) => family(face) === 'Material Symbols Outlined');
    expect(icons).toHaveLength(1);
    expect(icons[0]).toContain('../assets/icon-font/material-symbols-subset.woff2');
    expect(icons[0]).toMatch(/font-display:\s*block/);
    expect(css).not.toContain('@fontsource/material-symbols-outlined');
  });
});
