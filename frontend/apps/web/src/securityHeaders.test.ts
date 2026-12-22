import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');

describe('web production security headers', () => {
  it('ships browser security headers from the nginx host config', () => {
    const nginxConfig = readFileSync(resolve(appDir, 'nginx.conf'), 'utf8');

    expect(nginxConfig).toContain('add_header Content-Security-Policy');
    expect(nginxConfig).toContain("default-src 'self'");
    expect(nginxConfig).toContain("frame-ancestors 'none'");
    expect(nginxConfig).toContain("object-src 'none'");
    // Rendered at container start from the deployment's origins (B9); no static https: wildcard.
    const csp = /add_header Content-Security-Policy "([^"]+)" always;/.exec(nginxConfig)?.[1] ?? '';
    expect(csp).toContain('connect-src ${PARKIO_WEB_CSP_CONNECT_SRC};');
    expect(csp).not.toMatch(/connect-src[^;]*https:(\s|;)/);
    // img-src is derived from connect-src at start (CL-F39.2); no static https: wildcard either.
    expect(csp).toContain('img-src ${PARKIO_WEB_CSP_IMG_SRC};');
    expect(csp).not.toMatch(/img-src[^;]*https:(\s|;)/);
    expect(nginxConfig).toContain('add_header Referrer-Policy "strict-origin-when-cross-origin" always;');
    expect(nginxConfig).toContain('add_header X-Content-Type-Options "nosniff" always;');
    expect(nginxConfig).toContain('add_header X-Frame-Options "DENY" always;');
    expect(nginxConfig).toContain('add_header Permissions-Policy');
  });

  // The API is on the page's own origin (D-F4), where the header's strict-origin-when-cross-origin
  // sends the whole page URL as the referrer, with the one-time token of a reset or verification link.
  // The pages' own policy replaces the header's, and applies before the first script or style loads.
  it.each(['index.html', 'explore/index.html'])('%s sends its origin only as the referrer, to every host', (page) => {
    const html = readFileSync(resolve(appDir, page), 'utf8');

    expect(html.match(/<meta name="referrer"[^>]*>/g)).toEqual(['<meta name="referrer" content="strict-origin" />']);
    const policy = html.indexOf('<meta name="referrer"');
    for (const tag of ['<link', '<script', '<style']) {
      const first = html.indexOf(tag);
      if (first >= 0) expect(policy).toBeLessThan(first);
    }
  });
});
