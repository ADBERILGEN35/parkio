import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicDir = resolve(appDir, 'public');

function readHtml(path = 'index.html') {
  return readFileSync(resolve(appDir, path), 'utf8');
}

describe('app metadata and crawler surface', () => {
  it('keeps the SPA shell truthful about public Explore while leaving private routes noindex', () => {
    const html = readHtml();

    // Every route sets its localized title once it renders; until then the tab shows the brand
    // only, never an English phrase to a Turkish user (#811).
    expect(html).toContain('<title>Parkio</title>');
    expect(html).toContain('<meta property="og:title" content="Parkio" />');
    expect(html).toContain('<meta name="twitter:title" content="Parkio" />');
    expect(html).not.toContain('Public Parking Explore');
    // Until the app sets the visitor's language, the page is in the product's first language,
    // and so is the description that link previews and crawlers read.
    expect(html).toContain('<html lang="tr">');
    expect(html).toContain('<link rel="canonical" href="https://app.parkio.dev/explore" />');
    expect(html).toContain('<meta name="robots" content="noindex,follow" />');
    expect(html).toContain('<meta property="og:url" content="https://app.parkio.dev/explore" />');
    expect(html).toContain('Keşfet sayfası hesap gerektirmez');
    expect(html).not.toContain('without an account');
    expect(html).not.toMatch(/read-only|salt okunur/i);
    expect(html).not.toContain('Sign in to access authenticated parking tools.');
    expect(html).toContain(
      '<meta property="og:image" content="https://app.parkio.dev/og-parkio.png" />',
    );
    expect(html).toContain(
      '<meta name="twitter:image" content="https://app.parkio.dev/social-preview.png" />',
    );
    expect(html).not.toContain('Founder');
    expect(html).not.toContain('sameAs');
  });

  it('ships meaningful static explore HTML without a facility snapshot', () => {
    const html = readHtml('explore/index.html');

    // nginx serves a direct load of /explore from this file, so its tab title is the brand only
    // too, never an English phrase to a Turkish user, until the route sets its own (#811).
    expect(html).toContain('<title>Parkio</title>');
    expect(html).toContain('<meta property="og:title" content="Parkio" />');
    expect(html).toContain('<meta name="twitter:title" content="Parkio" />');
    expect(html).not.toMatch(/<title>[^<]*explore/i);
    expect(html).toContain('<link rel="canonical" href="https://app.parkio.dev/explore" />');
    expect(html).toContain('<meta name="robots" content="index,follow" />');
    expect(html).toContain('<meta property="og:url" content="https://app.parkio.dev/explore" />');
    // Painted before the app starts: in the product's first language, never an English block.
    expect(html).toContain('<html lang="tr">');
    const body = html.slice(html.indexOf('<body>'));
    expect(body).toContain('Parkio — Herkese açık otopark keşfi');
    expect(body).toContain('hesap');
    expect(body).not.toMatch(/Public parking|No account required/);
    // The structured data keeps the English name, which the image smoke test looks for.
    expect(html).toContain('Public parking explore');
    expect(html).not.toMatch(/read-only|salt okunur/i);
    expect(html).not.toMatch(/fixture|mock|snapshot/i);

    const jsonLd = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1];
    const parsed = JSON.parse(jsonLd ?? '{}') as { '@type': string; url: string };
    expect(parsed).toMatchObject({
      '@type': 'WebApplication',
      url: 'https://app.parkio.dev/explore',
    });
  });

  it('publishes an exact single-URL sitemap and disallows private routes', () => {
    const robots = readFileSync(resolve(publicDir, 'robots.txt'), 'utf8');
    const sitemap = readFileSync(resolve(publicDir, 'sitemap.xml'), 'utf8');

    expect(robots).toContain('Allow: /explore');
    for (const path of [
      '/login', '/register', '/forgot-password', '/reset-password', '/check-email',
      '/verify-email', '/map', '/spots/', '/facilities/', '/my-spots', '/upload',
      '/profile', '/reports', '/notifications', '/gamification', '/leaderboard',
      '/moderation', '/admin',
    ]) {
      expect(robots).toContain(`Disallow: ${path}`);
    }
    expect(robots).toContain('Sitemap: https://app.parkio.dev/sitemap.xml');
    expect(sitemap.match(/<loc>/g)).toHaveLength(1);
    expect(sitemap).toContain('<loc>https://app.parkio.dev/explore</loc>');
    expect(sitemap).not.toMatch(/login|register|\/map|profile|admin/);
  });
});
