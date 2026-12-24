import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { brotliDecompressSync } from 'node:zlib';
import type { ResolvedConfig, Rollup } from 'vite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { brotliAssetsPlugin } from '../vite-plugins/brotliAssets';

const nginxConfig = readFileSync(resolve(__dirname, '../nginx.conf'), 'utf8').replace(/\r\n/g, '\n');

const FILES: Record<string, string> = {
  'assets/main-1.js': 'console.log("ığüşöç");\n'.repeat(200),
  'assets/main-1.css': '.a{color:red}\n'.repeat(200),
  'assets/mark-1.svg': `<svg xmlns="http://www.w3.org/2000/svg">${'<path d="M0 0h1v1z"/>'.repeat(50)}</svg>`,
  'assets/tiny-1.js': 'export{};',
  'assets/inter-1.woff2': 'a font',
  'sw.js': 'self.skipWaiting();',
  'index.html': '<!doctype html>',
};

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'parkio-brotli-'));
  mkdirSync(join(root, 'dist/assets'), { recursive: true });
  for (const [name, content] of Object.entries(FILES)) writeFileSync(join(root, 'dist', name), content);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

/** What Vite does with the plugin once the files of the build are written. */
function writeCopies() {
  const plugin = brotliAssetsPlugin();
  (plugin.configResolved as (config: ResolvedConfig) => void)({
    root,
    build: { outDir: 'dist' },
  } as unknown as ResolvedConfig);
  const { handler } = plugin.writeBundle as { handler: (options: unknown, bundle: Rollup.OutputBundle) => void };
  handler({}, Object.fromEntries(Object.keys(FILES).map((name) => [name, {}])) as Rollup.OutputBundle);
}

describe('Brotli copies of the build', () => {
  it('lie beside each script, stylesheet and SVG in /assets/, and beside nothing else', () => {
    writeCopies();

    const copies = readdirSync(join(root, 'dist'), { recursive: true, encoding: 'utf8' })
      .filter((name) => name.endsWith('.br'))
      .map((name) => name.replaceAll('\\', '/'))
      .sort();
    expect(copies).toEqual([
      'assets/main-1.css.br',
      'assets/main-1.js.br',
      'assets/mark-1.svg.br',
      'assets/tiny-1.js.br',
    ]);
    for (const copy of copies) {
      const file = readFileSync(join(root, 'dist', copy.replace(/\.br$/, '')));
      expect(brotliDecompressSync(readFileSync(join(root, 'dist', copy))).equals(file), copy).toBe(true);
    }
  });

  it('are the same in every build of the same files', () => {
    writeCopies();
    const first = readFileSync(join(root, 'dist/assets/main-1.js.br'));
    writeCopies();
    expect(readFileSync(join(root, 'dist/assets/main-1.js.br')).equals(first)).toBe(true);
  });

  // The rule of nginx.conf, read from the file: JavaScript and PCRE read this pattern alike.
  it('are chosen by nginx for a browser that accepts Brotli, and for no other', () => {
    const rule = /map \$http_accept_encoding \$parkio_brotli_suffix \{\s*"~\*(.+)" \.br;\s*default "";\s*\}/.exec(nginxConfig);
    expect(rule, 'nginx.conf has no map that chooses the copy').not.toBeNull();
    const accepts = new RegExp(rule![1]!, 'i');

    for (const header of ['br', 'gzip, deflate, br, zstd', 'gzip,br', 'br;q=1.0, gzip;q=0.8', 'gzip, br; q=0.1']) {
      expect(accepts.test(header), header).toBe(true);
    }
    for (const header of ['', 'gzip, deflate', 'zstd', '*', 'br;q=0', 'br; q=0.0, gzip', 'gzip;q=1, br;q=0.000', 'brx', 'x-br']) {
      expect(accepts.test(header), header).toBe(false);
    }
  });

  // Without the name of the encoding a browser would take the Brotli bytes for the script itself: a white page.
  it('are named as Brotli by nginx, and the files themselves are not', () => {
    const rule = /map \$uri \$parkio_asset_encoding \{\s*~(\S+) br;\s*default "";\s*\}/.exec(nginxConfig);
    expect(rule, 'nginx.conf has no map that names the encoding').not.toBeNull();
    const isCopy = new RegExp(rule![1]!);

    expect(isCopy.test('/assets/main-1.js.br')).toBe(true);
    expect(isCopy.test('/assets/main-1.js')).toBe(false);
  });

  it.each([
    ['js', 'application/javascript'],
    ['css', 'text/css'],
    ['svg', 'image/svg+xml'],
  ])('keep the type of a .%s file, and say that they are Brotli', (extension, type) => {
    const start = nginxConfig.indexOf(`location ~ \\.${extension}$ {`);
    expect(start, `nginx.conf has no location for .${extension}`).toBeGreaterThan(nginxConfig.indexOf('location /assets/ {'));
    const body = nginxConfig.slice(start, nginxConfig.indexOf('=404;', start) + 5);

    expect(body).toContain(`types { ${type} ${extension} br; }`);
    expect(body).toContain('add_header Content-Encoding $parkio_asset_encoding;');
    expect(body).toContain('add_header Vary "Accept-Encoding";');
    expect(body).toContain('try_files $uri$parkio_brotli_suffix $uri =404;');
  });
});
