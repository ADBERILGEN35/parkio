import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ResolvedConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import {
  type ReleaseFile,
  SW_VERSION_PLACEHOLDER,
  UNREGISTER_WORKER,
  buildServiceWorkerMode,
  releaseFiles,
  serviceWorkerVersion,
  serviceWorkerVersionPlugin,
  stampServiceWorker,
} from '../../vite-plugins/serviceWorkerVersion';
import { WORKER_CACHE_PREFIX } from './registerServiceWorker';

describe('service worker version stamping (CL-F39.3)', () => {
  const release: ReleaseFile[] = [
    ['index.html', '<script src="/assets/app-AAAA.js"></script>'],
    ['assets/app-AAAA.js', 'console.log("a")'],
    ['offline.html', 'offline'],
  ];

  it('derives a stable version from every file of the release', () => {
    const version = serviceWorkerVersion(release);

    expect(version).toMatch(/^[0-9a-f]{16}$/);
    expect(serviceWorkerVersion([...release].reverse())).toBe(version);
    expect(serviceWorkerVersion([...release.slice(0, 2), ['offline.html', 'offline, revised']])).not.toBe(version);
    expect(serviceWorkerVersion([release[0], ['assets/app-BBBB.js', 'console.log("a")'], release[2]])).not.toBe(
      version,
    );
  });

  it('reads the release without the worker itself', () => {
    const dir = mkdtempSync(join(tmpdir(), 'parkio-sw-version-'));
    try {
      mkdirSync(join(dir, 'assets'));
      writeFileSync(join(dir, 'assets', 'app-AAAA.js'), 'a');
      writeFileSync(join(dir, 'index.html'), 'i');
      writeFileSync(join(dir, 'sw.js'), 'worker');

      expect(releaseFiles(dir).map(([name]) => name).sort()).toEqual(['assets/app-AAAA.js', 'index.html']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('replaces the placeholder and refuses a worker without one', () => {
    const version = serviceWorkerVersion(release);

    expect(stampServiceWorker(`const v = '${SW_VERSION_PLACEHOLDER}';`, version)).toBe(`const v = '${version}';`);
    expect(() => stampServiceWorker("const v = 'fixed';", version)).toThrow(/placeholder/);
    expect(() => stampServiceWorker(`'${SW_VERSION_PLACEHOLDER}'`, 'not-a-version')).toThrow(/version/);
  });
});

describe('VITE_SERVICE_WORKER_MODE in the build (D-F2)', () => {
  it('takes on, off and unregister, reads an unset or empty value as off, and refuses anything else', () => {
    expect(buildServiceWorkerMode('on')).toBe('on');
    expect(buildServiceWorkerMode('off')).toBe('off');
    expect(buildServiceWorkerMode('unregister')).toBe('unregister');
    expect(buildServiceWorkerMode(undefined)).toBe('off');
    expect(buildServiceWorkerMode('')).toBe('off');
    expect(() => buildServiceWorkerMode('ON')).toThrow(/VITE_SERVICE_WORKER_MODE.*on, off, unregister/);
    expect(() => buildServiceWorkerMode('true')).toThrow(/VITE_SERVICE_WORKER_MODE/);
  });

  /** Runs the plugin over a written output folder, as `vite build` does, and returns dist/sw.js. */
  function buildWorker(mode: string | undefined) {
    const root = mkdtempSync(join(tmpdir(), 'parkio-sw-mode-'));
    try {
      mkdirSync(join(root, 'dist', 'assets'), { recursive: true });
      writeFileSync(join(root, 'dist', 'index.html'), '<script src="/assets/app-AAAA.js"></script>');
      writeFileSync(join(root, 'dist', 'assets', 'app-AAAA.js'), 'console.log("a")');
      writeFileSync(join(root, 'dist', 'sw.js'), `const v = '${SW_VERSION_PLACEHOLDER}';`);
      const plugin = serviceWorkerVersionPlugin();
      const env = mode === undefined ? {} : { VITE_SERVICE_WORKER_MODE: mode };
      (plugin.configResolved as (config: ResolvedConfig) => void)({
        root,
        build: { outDir: 'dist' },
        env,
      } as unknown as ResolvedConfig);
      (plugin.writeBundle as () => void)();
      return readFileSync(join(root, 'dist', 'sw.js'), 'utf8');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it('stamps the worker in an on or off build, and when the mode is unset', () => {
    for (const mode of ['on', 'off', undefined]) {
      expect(buildWorker(mode)).toMatch(/^const v = '[0-9a-f]{16}';$/);
    }
  });

  it('ships the self-removing worker as /sw.js in an unregister build', () => {
    expect(buildWorker('unregister')).toBe(UNREGISTER_WORKER);
  });

  it('stops a build with an unknown mode before anything is written', () => {
    expect(() => buildWorker('enabled')).toThrow(/VITE_SERVICE_WORKER_MODE/);
  });

  it('removes the caches the worker makes and the page removes in an unregister build', () => {
    const worker = readFileSync(join(__dirname, '../../public/sw.js'), 'utf8');

    expect(worker).toContain(`const CACHE_NAME = \`${WORKER_CACHE_PREFIX}\${CACHE_VERSION}\`;`);
    expect(UNREGISTER_WORKER).toContain(`'${WORKER_CACHE_PREFIX}'`);
  });
});
