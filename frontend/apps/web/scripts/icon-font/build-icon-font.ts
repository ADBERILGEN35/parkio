/**
 * Writes src/assets/icon-font/material-symbols-subset.woff2 and its name list from the installed
 * @fontsource/material-symbols-outlined package. Run from frontend/apps/web (Node 22.18 or newer):
 *
 *   node scripts/icon-font/build-icon-font.ts
 *
 * The names are every icon name the source spells as a string literal (see iconNamesInSource);
 * names given as arguments are added to them.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconNamesInSource, ligatureNames, readWoff, readWoff2, subsetIconFont, writeWoff2 } from './subset.ts';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(path.join(appRoot, 'package.json'));
const sourceFont = require.resolve(
  '@fontsource/material-symbols-outlined/files/material-symbols-outlined-latin-400-normal.woff',
);
const outputDir = path.join(appRoot, 'src/assets/icon-font');

const source = readWoff(readFileSync(sourceFont));
const fontNames = new Set(ligatureNames(source).keys());
const names = [
  ...new Set([
    ...iconNamesInSource([path.join(appRoot, 'src'), path.join(appRoot, '../../packages/ui/src')], fontNames),
    ...process.argv.slice(2),
  ]),
].sort();

const woff2 = writeWoff2(subsetIconFont(source, names));
const written = [...ligatureNames(readWoff2(woff2)).keys()].sort();
if (written.join() !== names.join()) throw new Error('the written font does not draw exactly the requested names');

writeFileSync(path.join(outputDir, 'material-symbols-subset.woff2'), woff2);
writeFileSync(path.join(outputDir, 'icon-names.json'), `${JSON.stringify(names, null, 2)}\n`);
console.log(`${names.length} icons, ${woff2.length} bytes (source font: ${fontNames.size} icons)`);
