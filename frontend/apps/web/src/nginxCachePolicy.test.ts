import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const nginxConfig = readFileSync(resolve(appDir, 'nginx.conf'), 'utf8').replace(/\r\n/g, '\n');

/** Body of the `location <selector> { ... }` block, or undefined when the config has none. */
function locationBody(selector: string): string | undefined {
  const start = nginxConfig.indexOf(`location ${selector} {`);
  if (start < 0) return undefined;
  const open = nginxConfig.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < nginxConfig.length; index += 1) {
    if (nginxConfig[index] === '{') depth += 1;
    if (nginxConfig[index] === '}') {
      depth -= 1;
      if (depth === 0) return nginxConfig.slice(open + 1, index);
    }
  }
  return undefined;
}

const NO_CACHE = 'add_header Cache-Control "no-cache";';

/**
 * The HTML entries name the hashed bundles of one release. A browser that reuses an entry
 * without asking keeps loading the previous release, and its lazy chunks are gone after a deploy.
 * The image smoke test (scripts/smoke-image.mjs) checks the same headers on the running image.
 */
describe('web image cache policy', () => {
  it.each(['= /explore', '= /explore/', '= /index.html', '= /explore/index.html'])(
    'location %s revalidates the HTML entry on every load',
    (selector) => {
      expect(locationBody(selector), `nginx.conf has no "location ${selector}"`).toContain(NO_CACHE);
    },
  );

  it.each(['= /explore', '= /explore/'])('location %s serves the static public entry', (selector) => {
    expect(locationBody(selector)).toContain('try_files /explore/index.html =404;');
  });

  it('revalidates the service worker and the manifest, and types the manifest', () => {
    expect(locationBody('= /sw.js')).toContain(NO_CACHE);
    const manifest = locationBody('= /manifest.webmanifest');
    expect(manifest).toContain(NO_CACHE);
    expect(manifest).toContain('default_type application/manifest+json;');
  });

  it('caches hashed assets for a year and answers 404 for a missing one', () => {
    const assets = locationBody('/assets/');
    expect(assets).toContain('add_header Cache-Control "public, max-age=31536000, immutable";');
    expect(assets).toContain('try_files $uri =404;');
  });

  it.each(['/icons/', '/brand/', '~ ^/[^/]+\\.(?:png|svg|ico|txt|xml)$'])(
    'location %s gives unhashed files a short lifetime and no SPA fallback',
    (selector) => {
      const body = locationBody(selector);
      expect(body, `nginx.conf has no "location ${selector}"`).toContain('try_files $uri =404;');
      const maxAge = /add_header Cache-Control "public, max-age=(\d+)";/.exec(body ?? '')?.[1];
      expect(maxAge, 'a public max-age without immutable').toBeDefined();
      expect(Number(maxAge)).toBeGreaterThan(0);
      expect(Number(maxAge)).toBeLessThanOrEqual(86_400);
    },
  );
});
