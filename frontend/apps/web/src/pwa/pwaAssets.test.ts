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

  it('keeps API and auth traffic out of the service worker cache', () => {
    const worker = readFileSync(resolve(publicDir, 'sw.js'), 'utf8');

    expect(worker).toContain('SENSITIVE_PATH');
    expect(worker).toContain("request.headers.has('authorization')");
    expect(worker).not.toContain("url.pathname.startsWith('/api/')");
    expect(worker).not.toContain("url.pathname.startsWith('/auth/')");
    expect(worker).not.toContain('VITE_API_BASE_URL');
  });
});
