import type { Rollup } from 'vite';
import { describe, expect, it } from 'vitest';
import ENGLISH_FILE from './i18n/catalogues/en?address';
import { ENGLISH_CATALOGUE, modulePath } from '../vite-plugins/bootAssets';
import { fileAddressPlugin } from '../vite-plugins/fileAddress';

const FILE = '/repo/web/src/i18n/catalogues/en.ts';

/** The plugin's hooks, called as Rollup calls them, with the part of its context that they use. */
function pluginRun(command: 'build' | 'serve', found = true) {
  const plugin = fileAddressPlugin();
  const emitted: Rollup.EmittedFile[] = [];
  const context = {
    resolve: async () => (found ? { id: FILE } : null),
    emitFile: (file: Rollup.EmittedFile) => `file${emitted.push(file)}`,
    error: (message: string): never => {
      throw new Error(message);
    },
  };
  const call = (hook: unknown, ...args: unknown[]) =>
    (hook as (this: typeof context, ...args: unknown[]) => unknown).apply(context, args);
  call(plugin.configResolved, { command, root: '/repo/web', base: '/' });
  return {
    emitted,
    resolveId: (source: string) =>
      call(plugin.resolveId, source, '/repo/web/src/i18n/catalogueBackend.ts', {}) as Promise<string | null>,
    load: (id: string) => call(plugin.load, id),
  };
}

describe('the address of a file that is also loaded on demand', () => {
  it('is the address of an entry of the build, which keeps the names of its exports', async () => {
    const run = pluginRun('build');
    const id = await run.resolveId('./catalogues/en?address');
    expect(run.load(id!)).toBe('export default import.meta.ROLLUP_FILE_URL_file1;');
    expect(run.emitted).toEqual([{ type: 'chunk', id: FILE, name: 'en', preserveSignature: 'strict' }]);
  });

  it('is the address of the source file in the dev server and in the tests', async () => {
    const run = pluginRun('serve');
    expect(run.load((await run.resolveId('./catalogues/en?address'))!)).toBe(
      'export default "/src/i18n/catalogues/en.ts";',
    );
    expect(ENGLISH_FILE).toBe('/src/i18n/catalogues/en.ts');
  });

  it('is not taken for the file itself by the rules that keep English out of the start-up files', async () => {
    const path = modulePath((await pluginRun('build').resolveId('./catalogues/en?address'))!);
    expect(ENGLISH_CATALOGUE.filter((rule) => rule.test(path))).toEqual([]);
    expect(ENGLISH_CATALOGUE.some((rule) => rule.test(modulePath(FILE)))).toBe(true);
  });

  it('leaves every other import alone, and refuses a file that does not exist', async () => {
    const run = pluginRun('build');
    await expect(run.resolveId('./catalogues/en')).resolves.toBeNull();
    expect(run.load(FILE)).toBeNull();
    await expect(pluginRun('build', false).resolveId('./gone?address')).rejects.toThrow('./gone does not exist');
  });
});
