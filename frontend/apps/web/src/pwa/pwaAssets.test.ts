import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const publicDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../public');

describe('PWA assets', () => {
  it('ships an installable web app manifest', () => {
    const manifest = JSON.parse(
      readFileSync(resolve(publicDir, 'manifest.webmanifest'), 'utf8'),
    ) as {
      name: string;
      display: string;
      start_url: string;
      theme_color?: string;
      background_color?: string;
      lang?: string;
      id?: string;
      icons: Array<{ type?: string; sizes?: string; purpose?: string }>;
    };

    expect(manifest.name).toBe('Parkio');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/');
    expect(manifest.theme_color?.toLowerCase()).toBe('#0050cb');
    // WX-22: the app's language and background, and a stable identity across start_url changes.
    expect(manifest.lang).toBe('tr');
    expect(manifest.id).toBe('/');
    expect(manifest.background_color?.toLowerCase()).toBe('#f8f9ff');
    expect(manifest.icons.some((icon) => icon.purpose === 'maskable')).toBe(true);
    expect(
      manifest.icons.some((icon) => icon.type === 'image/png' && icon.sizes === '192x192'),
    ).toBe(true);
    expect(
      manifest.icons.some((icon) => icon.type === 'image/png' && icon.sizes === '512x512'),
    ).toBe(true);
    expect(
      manifest.icons.some((icon) => icon.type === 'image/png' && icon.purpose === 'maskable'),
    ).toBe(true);
  });

  it('ships browser and social preview assets as crawler-friendly PNGs', () => {
    for (const asset of [
      'logo.svg',
      'brand/parkio-logo-mark.png',
      'icons/favicon-32.png',
      'icons/apple-touch-icon.png',
      'icons/parkio-icon-192.png',
      'icons/parkio-icon-512.png',
      'icons/parkio-maskable-512.png',
      'og-parkio.png',
      'social-preview.png',
    ]) {
      expect(existsSync(resolve(publicDir, asset))).toBe(true);
    }
  });

  // The worker keeps this page alone (public/sw.js), so the page needs no other file, no script
  // (the image's CSP allows only the app's own) and no promise of an "app shell" (WAUTH-16). Its
  // reload link is a plain link to the page's own address. Turkish first, as in the app (WX-22).
  it('ships an offline page that stands alone, in Turkish and English, with a reload link', () => {
    const page = readFileSync(resolve(publicDir, 'offline.html'), 'utf8');

    expect(page).toMatch(/<html lang="tr">/);
    expect(page).toMatch(/<section lang="en">/);
    expect(page).not.toMatch(/app shell/i);
    expect(page).not.toMatch(/<script/i);
    expect(page).not.toMatch(/\b(?:src|href)="[^"]/);
    expect(page.match(/<a href="">[^<]+<\/a>/g)).toEqual(['<a href="">Yenile</a>', '<a href="">Reload</a>']);
  });
});
