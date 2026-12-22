import path from 'node:path';
import type { Plugin } from 'vite';

const SUFFIX = '?address';
const PREFIX = '\0parkio:file-address:';

/**
 * `import address from './file?address'` gives the address at which the app serves a file that it
 * also loads with `import()`. `import()` alone cannot send a second request while the first one is
 * under way: the browser joins every import of the same address. With the address the app can ask
 * for the file under a new one (src/lib/importAgain.ts).
 *
 * The file becomes an entry of the build, so it stays a file of its own and keeps the names of its
 * exports. The dev server and the unit tests serve the source file.
 */
export function fileAddressPlugin(): Plugin {
  let root = '';
  let base = '/';
  let build = false;
  return {
    name: 'parkio-file-address',
    enforce: 'pre',
    configResolved(config) {
      root = config.root;
      base = config.base;
      build = config.command === 'build';
    },
    async resolveId(source, importer, options) {
      if (!source.endsWith(SUFFIX)) return null;
      const file = source.slice(0, -SUFFIX.length);
      const resolved = await this.resolve(file, importer, { ...options, skipSelf: true });
      if (!resolved) this.error(`${file} does not exist, so it has no address`);
      // Not the file's own id: the rules that go by path (bootAssets.ts) would take the few bytes of
      // the address for the file itself. The colon keeps them from matching its extension.
      return `${PREFIX}${resolved.id}:`;
    },
    load(id) {
      if (!id.startsWith(PREFIX)) return null;
      const file = id.slice(PREFIX.length, -1);
      if (!build) {
        const address = path.relative(root, file).split(path.sep).join('/');
        return `export default ${JSON.stringify(base + address)};`;
      }
      const reference = this.emitFile({
        type: 'chunk',
        id: file,
        name: path.parse(file).name,
        preserveSignature: 'strict',
      });
      // Rollup writes this as `new URL('<file>', import.meta.url).href`.
      return `export default import.meta.ROLLUP_FILE_URL_${reference};`;
    },
  };
}
