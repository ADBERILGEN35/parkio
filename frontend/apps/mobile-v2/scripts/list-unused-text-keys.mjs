#!/usr/bin/env node
/**
 * Lists the text keys of src/i18n/translations.ts that no source file can reach, one per line.
 *
 *   node scripts/list-unused-text-keys.mjs [extra key ...]
 *
 * An extra key is judged as if it were in the catalogue. src/i18n/__tests__/unusedKeys.test.ts runs
 * this file, in its own process: inside Jest, Babel would first rewrite the TypeScript compiler.
 *
 * It reads every string of the sources, not only `t(...)` calls: keys also travel through tables,
 * props and the shared packages (@parkio/geo names keys of the recommendation cards). A string built
 * at run time (`status.${value}`) reaches every key it can spell.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const catalogue = path.join(appRoot, 'src/i18n/translations.ts');
const sourceRoots = [
  path.join(appRoot, 'src'),
  path.join(appRoot, 'app'),
  path.resolve(appRoot, '../../packages'),
];
const SKIPPED_FOLDERS = new Set(['node_modules', 'dist', '__tests__']);

/** Stands for a part of a string that is only known at run time. */
const HOLE = '\u0000';
/** A built string counts only when it spells a part of a key next to a dot: `status.${value}`. */
const NAMES_A_GROUP = /^[\w.\u0000-]*(?:\w\.|\.\w)[\w.\u0000-]*$/;

function sourceFiles(folder) {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(folder, entry.name);
    if (entry.isDirectory()) return SKIPPED_FOLDERS.has(entry.name) ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !/\.(?:test|spec|d)\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const parse = (file) => ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest);

/** The keys written out in the `tr` table; those of the shared error catalogue come from @parkio/types. */
function catalogueKeys() {
  const keys = [];
  const visit = (node, inTable) => {
    const table = inTable || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'tr');
    if (table && ts.isPropertyAssignment(node) && ts.isStringLiteral(node.name)) keys.push(node.name.text);
    ts.forEachChild(node, (child) => visit(child, table));
  };
  visit(parse(catalogue), false);
  return keys;
}

/** `countLabel(t, 'spot.verifications', n)` reaches `spot.verificationsOne` as well. */
const COUNTS = /\bcountLabel\(/;

const literals = new Set();
const built = new Set();
let counts = false;
const visit = (node) => {
  if (ts.isStringLiteralLike(node)) {
    literals.add(node.text);
    if (counts) literals.add(`${node.text}One`);
  } else if (ts.isTemplateExpression(node)) {
    built.add(node.head.text + node.templateSpans.map((span) => HOLE + span.literal.text).join(''));
  } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const part = (side) => (ts.isStringLiteralLike(side) ? side.text : HOLE);
    built.add(part(node.left) + part(node.right));
  }
  ts.forEachChild(node, visit);
};
for (const file of sourceRoots.flatMap(sourceFiles)) {
  if (file === catalogue) continue;
  counts = COUNTS.test(fs.readFileSync(file, 'utf8'));
  visit(parse(file));
}
const patterns = [...built]
  .filter((text) => NAMES_A_GROUP.test(text))
  .map((text) => new RegExp(`^${text.replaceAll('.', '\\.').replaceAll(HOLE, '[\\w.-]+')}$`));

const keys = catalogueKeys();
if (keys.length === 0) {
  console.error('list-unused-text-keys: no key found in src/i18n/translations.ts');
  process.exit(1);
}
for (const key of [...keys, ...process.argv.slice(2)]) {
  if (!literals.has(key) && !patterns.some((pattern) => pattern.test(key))) console.log(key);
}
