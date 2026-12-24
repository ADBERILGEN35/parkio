import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { brotliCompressSync, constants } from 'node:zlib';
import type { Plugin } from 'vite';

/** The files of the build that are text. Fonts and photos are compressed already, by their own formats. */
const TEXT_ASSET = /^assets\/.+\.(?:js|css|svg)$/;

/**
 * Writes a Brotli copy, `name.js.br`, beside each script, stylesheet and SVG in /assets/, which the web
 * container's nginx hands to browsers that accept Brotli (nginx.conf). The highest level takes a few
 * seconds, once for the whole build; the proxy in front compresses at a quick level, again for every
 * visitor.
 */
export function brotliAssetsPlugin(): Plugin {
  let outDir = '';
  return {
    name: 'parkio-brotli-assets',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    writeBundle: {
      // After every other step on the written files, which a copy must repeat letter for letter.
      order: 'post',
      sequential: true,
      handler(_options, bundle) {
        for (const fileName of Object.keys(bundle).filter((name) => TEXT_ASSET.test(name))) {
          const file = path.join(outDir, fileName);
          const content = readFileSync(file);
          writeFileSync(
            `${file}.br`,
            brotliCompressSync(content, {
              params: {
                [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT,
                [constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
                [constants.BROTLI_PARAM_SIZE_HINT]: content.byteLength,
              },
            }),
          );
        }
      },
    },
  };
}
