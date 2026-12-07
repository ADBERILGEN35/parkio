import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * #674: the shared error catalogue (`packages/types/src/api-error-catalogue.json`) must hold a
 * Turkish and an English message for every code the services and the gateway put in an `ApiError`
 * body, and for no other code, so that neither app shows a backend's raw English message or keeps
 * a mapping for a code nothing emits. Node built-ins only: backend CI runs this without an install,
 * so a backend change that adds a code fails there too.
 *
 * Codes are collected from:
 * - every enum in a `*ErrorCode.java` file under `services/<service>/src/main/java`, constant by
 *   constant (annotations are skipped; a constant it cannot read fails the check);
 * - the literal codes the handlers, filters and writers put in error bodies (EMITTERS below), and
 *   the status-to-code arms of the exception handlers (HANDLER_EMITTERS).
 */

const CODE = '([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)';

/** Calls that put a literal code into an error body, wherever they are. */
const EMITTERS = [
  // ApiError.of("CODE", ...) and new ApiError("CODE", ...)
  new RegExp(String.raw`ApiError\.of\(\s*"${CODE}"`, 'g'),
  new RegExp(String.raw`new ApiError\(\s*"${CODE}"`, 'g'),
  // Gateway: errorWriter.write(exchange, HttpStatus.X, "CODE", ...)
  new RegExp(String.raw`\.write\(\s*exchange\s*,\s*HttpStatus\.\w+\s*,\s*"${CODE}"`, 'g'),
  // Gateway waitlist handler: error(exchange, "CODE", ...)
  new RegExp(String.raw`\berror\(\s*exchange\s*,\s*"${CODE}"`, 'g'),
  // Exceptions that carry their code: new IdempotencyException("CODE", ...), new Waitlist…Exception("CODE")
  new RegExp(String.raw`new (?:Idempotency|Waitlist\w*)Exception\(\s*(?:[^"()]*,\s*)?"${CODE}"`, 'g'),
];

/** Map-built bodies: body.put("code", "CODE") and body.put("code", cond ? "A" : "B"). */
const MAP_CODE = /\.put\(\s*"code"\s*,\s*([^;]*?)\)\s*;/g;

/** Inside exception handlers only: status-to-code switch arms and ternaries. */
const HANDLER_FILE = /(?:ExceptionHandler|AccessDeniedHandler|AuthenticationEntryPoint)\.java$/;
const HANDLER_EMITTERS = [
  new RegExp(String.raw`->\s*"${CODE}"\s*;`, 'g'),
  new RegExp(String.raw`\?\s*"${CODE}"\s*:\s*"${CODE}"`, 'g'),
];

const LITERAL = new RegExp(String.raw`"${CODE}"`, 'g');

/** Java source with comments removed and string and char literals emptied, in one pass. */
function stripCommentsAndLiterals(source) {
  let out = '';
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (character === '/' && next === '/') {
      const end = source.indexOf('\n', index);
      index = end === -1 ? source.length : end - 1;
    } else if (character === '/' && next === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 1;
    } else if (character === '"' || character === "'") {
      let end = index + 1;
      while (end < source.length && source[end] !== character) end += source[end] === '\\' ? 2 : 1;
      out += character + character;
      index = end;
    } else {
      out += character;
    }
  }
  return out;
}

/** A Java annotation's name (`@Deprecated`, `@com.example.Documented`); its arguments are already gone. */
const ANNOTATION = /@[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*/g;
const CONSTANT = /^[A-Z][A-Z0-9_]*$/;

/**
 * The constants of a Java enum's source, in declaration order, without comments, annotations or
 * arguments. Throws on anything else between the separators, so that no constant is skipped unseen.
 */
export function enumConstants(source) {
  const code = stripCommentsAndLiterals(source);
  const start = /\benum\s+\w+[^{]*\{/.exec(code);
  if (!start) return [];
  const body = code.slice(start.index + start[0].length);
  let depth = 0;
  let constants = '';
  for (const character of body) {
    if (character === '(' || character === '{') {
      depth += 1;
    } else if (character === ')' || character === '}') {
      if (depth === 0) break;
      depth -= 1;
    } else if (character === ';' && depth === 0) {
      break;
    } else if (depth === 0) {
      constants += character;
    }
  }
  const names = constants
    .replace(ANNOTATION, ' ')
    .split(',')
    .map((name) => name.trim().replace(/\s+/g, ' '))
    .filter((name) => name !== '');
  for (const name of names) {
    if (!CONSTANT.test(name)) throw new Error(`cannot read the enum constant "${name}"`);
  }
  return names;
}

/** The literal codes a Java source puts in error bodies (EMITTERS, MAP_CODE, HANDLER_EMITTERS). */
export function emittedLiteralCodes(source, fileName) {
  const codes = new Set();
  const addGroups = (pattern) => {
    for (const match of source.matchAll(pattern)) {
      for (const group of match.slice(1)) if (group) codes.add(group);
    }
  };
  EMITTERS.forEach(addGroups);
  for (const match of source.matchAll(MAP_CODE)) {
    for (const literal of match[1].matchAll(LITERAL)) codes.add(literal[1]);
  }
  if (HANDLER_FILE.test(fileName)) HANDLER_EMITTERS.forEach(addGroups);
  return codes;
}

async function javaSources(directory) {
  let entries;
  try {
    entries = await readdir(directory, { recursive: true, withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.java'))
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
    .sort();
}

/** Every code under `servicesRoot`, each with where it comes from (`service:File.java`). */
export async function collectServiceErrorCodes(servicesRoot) {
  const codes = new Map();
  const add = (code, source) => {
    if (!codes.has(code)) codes.set(code, new Set());
    codes.get(code).add(source);
  };
  const services = (await readdir(servicesRoot, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  for (const service of services) {
    for (const file of await javaSources(path.join(servicesRoot, service, 'src/main/java'))) {
      const fileName = path.basename(file);
      const source = await readFile(file, 'utf8');
      const where = `${service}:${fileName}`;
      if (/ErrorCode\.java$/.test(fileName)) {
        let constants;
        try {
          constants = enumConstants(source);
        } catch (error) {
          throw new Error(`${where}: ${error.message}`, { cause: error });
        }
        for (const code of constants) add(code, where);
      }
      for (const code of emittedLiteralCodes(source, fileName)) add(code, where);
    }
  }
  return codes;
}

/** Problems with the catalogue's own entries: each needs a non-empty `tr` and `en`, nothing more. */
export function catalogueEntryProblems(catalogue) {
  const problems = [];
  for (const [code, entry] of Object.entries(catalogue)) {
    const keys = entry && typeof entry === 'object' ? Object.keys(entry).sort().join(',') : '';
    if (keys !== 'en,tr') {
      problems.push(`${code}: an entry must have exactly a "tr" and an "en" message`);
      continue;
    }
    for (const locale of ['tr', 'en']) {
      if (typeof entry[locale] !== 'string' || entry[locale].trim() === '') {
        problems.push(`${code}: the "${locale}" message is empty`);
      }
    }
  }
  return problems;
}

/**
 * Compares the emitted codes with the catalogue: `missing` codes have no message, `unused` entries
 * map a code that nothing emits, `problems` are malformed entries.
 */
export function compareErrorCatalogue(emitted, catalogue) {
  const missing = [...emitted.keys()]
    .filter((code) => !Object.prototype.hasOwnProperty.call(catalogue, code))
    .sort()
    .map((code) => ({ code, sources: [...emitted.get(code)].sort() }));
  const unused = Object.keys(catalogue)
    .filter((code) => !emitted.has(code))
    .sort();
  return { missing, unused, problems: catalogueEntryProblems(catalogue) };
}

export async function checkErrorCatalogue({ servicesRoot, cataloguePath }) {
  const [emitted, catalogue] = await Promise.all([
    collectServiceErrorCodes(servicesRoot),
    readFile(cataloguePath, 'utf8').then((text) => JSON.parse(text)),
  ]);
  return { ...compareErrorCatalogue(emitted, catalogue), emitted, catalogue };
}

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export const DEFAULT_PATHS = Object.freeze({
  servicesRoot: path.resolve(frontendRoot, '../services'),
  cataloguePath: path.join(frontendRoot, 'packages/types/src/api-error-catalogue.json'),
});

async function runCli() {
  let result;
  try {
    result = await checkErrorCatalogue(DEFAULT_PATHS);
  } catch (error) {
    console.error(`Error catalogue coverage could not read the services: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  for (const { code, sources } of result.missing) {
    console.error(`${code}: emitted by ${sources.join(', ')}, but the catalogue has no message for it`);
  }
  for (const code of result.unused) {
    console.error(`${code}: the catalogue maps it, but no service or the gateway emits it`);
  }
  for (const problem of result.problems) console.error(problem);
  if (result.missing.length || result.unused.length || result.problems.length) {
    console.error(`Edit ${path.relative(process.cwd(), DEFAULT_PATHS.cataloguePath)}.`);
    process.exitCode = 1;
    return;
  }
  console.log(`Error catalogue coverage passed: ${result.emitted.size} codes, each with a tr and an en message.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runCli();
}
