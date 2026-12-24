import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Both apps call the backend through `packages/api-client`. Each operation it sends (a method and a
 * path) has to be one that a controller of a service or of the gateway maps. No other test sees a
 * path that was renamed on one side: the tests of the services change with it, and the tests of the
 * apps answer their own mocks. Node built-ins only: backend CI runs this without an install, so a
 * change of a controller fails there too.
 *
 * Only names are compared: not the fields of requests and answers, and not whether the gateway lets
 * a request through.
 */
const CLIENT_DIR = 'frontend/packages/api-client/src';
/** What both apps put in front of the client's paths (their `baseURL`). */
const API_PREFIX = '/api/v1';

const lineOf = (source, index) => source.slice(0, index).split('\n').length;

/** What stands before a `/` that starts a regular expression and does not divide. */
const BEFORE_REGEX = /(?:^|[([{,;=:!&|?]|=>|\breturn)\s*$/;

/**
 * `bare`: the source with its comments, regular expressions and the contents of its strings and
 * templates blanked, so that a search in it finds code only. `literals` and `holes`: where each
 * string or template, and each `${…}` of a template, starts and ends.
 */
function outline(source) {
  const bare = source.split('');
  const literals = new Map();
  const holes = new Map();
  const blank = (from, to) => {
    for (let index = from; index < to; index += 1) if (bare[index] !== '\n') bare[index] = ' ';
  };
  const behind = (text, from) => {
    const index = source.indexOf(text, from);
    return index === -1 ? source.length : index + text.length;
  };
  const behindRegex = (start) => {
    let index = start + 1;
    for (let inClass = false; index < source.length && (inClass || source[index] !== '/'); index += 1) {
      if (source[index] === '\\') index += 1;
      else if (source[index] === '[') inClass = true;
      else if (source[index] === ']') inClass = false;
    }
    return index + 1;
  };
  const behindLiteral = (start) => {
    const quote = source.startsWith('"""', start) ? '"""' : source[start];
    let index = start + quote.length;
    while (index < source.length && !source.startsWith(quote, index)) {
      if (quote === '`' && source.startsWith('${', index)) {
        const end = walk(index + 2, true);
        holes.set(index, end);
        index = end;
      } else index += source[index] === '\\' ? 2 : 1;
    }
    return index + quote.length;
  };
  /** Goes through the code, to its end or behind the `}` that closes a hole of a template. */
  const walk = (from, inHole) => {
    let index = from;
    for (let depth = 0; index < source.length; ) {
      const start = index;
      if (source.startsWith('//', index)) blank(start, (index = behind('\n', index)));
      else if (source.startsWith('/*', index)) blank(start, (index = behind('*/', index + 2)));
      else if (source[index] === '/' && BEFORE_REGEX.test(bare.slice(Math.max(0, start - 40), start).join(''))) {
        blank(start, (index = behindRegex(index)));
      } else if (`'"\``.includes(source[index])) {
        index = behindLiteral(index);
        literals.set(start, index);
        blank(start + 1, index - 1);
      } else {
        if (source[index] === '{') depth += 1;
        if (source[index] === '}') depth -= 1;
        index += 1;
        if (inHole && depth < 0) return index;
      }
    }
    return index;
  };
  walk(0, false);
  return { bare: bare.join(''), literals, holes };
}

/** The index behind the bracket that closes the one at `start`. */
function behindBracket(bare, start) {
  const open = bare[start];
  const close = { '(': ')', '{': '}', '<': '>' }[open];
  let depth = 0;
  for (let index = start; index < bare.length; index += 1) {
    if (bare[index] === open) depth += 1;
    else if (bare[index] === close && bare[index - 1] !== '=') depth -= 1; // the `>` of `=>` closes nothing
    if (depth === 0) return index + 1;
  }
  throw new Error(`line ${lineOf(bare, start)}: this ${open} is not closed`);
}

/** Where the first argument starts of the call whose name ends at `index`; -1 when it is no call. */
function firstArgument(bare, index) {
  const skipSpace = (from) => from + bare.slice(from).search(/\S|$/);
  let at = skipSpace(index);
  if (bare[at] === '<') at = skipSpace(behindBracket(bare, at));
  return bare[at] === '(' ? skipSpace(at + 1) : -1;
}

/**
 * The operations of one file of the client: `{ method, path, line }`, a variable part of the path
 * as `{}`. A path that is no argument of a call, such as one in a list, has no method. Throws on a
 * call whose path it cannot read, so that none is skipped unseen.
 */
export function clientOperations(source) {
  const { bare, literals, holes } = outline(source);
  const pathAt = (start) => {
    const end = literals.get(start) - 1;
    let text = '';
    for (let index = start + 1; index < end; index += 1) {
      if (!holes.has(index)) text += source[index];
      else if (source.startsWith('${toQuery(', index)) break; // the query string, or nothing
      else if (!text.endsWith('/')) throw new Error(`line ${lineOf(source, start)}: cannot read ${source.slice(start, end + 1)}`);
      else {
        text += '{}';
        index = holes.get(index) - 1;
      }
    }
    return text.split('?')[0];
  };
  const unread = new Set([...literals.keys()].filter((start) => /^\/[a-z]/.test(source.slice(start + 1, start + 3))));
  const operations = [];
  const take = (method, start) => {
    if (method && !/^\s*[,)]/.test(bare.slice(literals.get(start)))) {
      throw new Error(`line ${lineOf(source, start)}: cannot read a path that is put together with an operator`);
    }
    operations.push({ method, path: pathAt(start), line: lineOf(source, start) });
    unread.delete(start);
  };

  const helpers = [];
  for (const call of bare.matchAll(/\bclient\s*\.\s*(get|post|put|patch|delete)\b/g)) {
    const method = call[1].toUpperCase();
    const start = firstArgument(bare, call.index + call[0].length);
    if (unread.has(start)) {
      take(method, start);
      continue;
    }
    // A function of the same file that gets the path as an argument: its callers hold the paths.
    const parameter = /^(\w+)\s*[,)]/.exec(bare.slice(start))?.[1];
    const declaration = new RegExp(String.raw`\b(?:const|function)\s+(\w+)\b[^;{]*?\(\s*${parameter}\s*:`, 'g');
    const helper = parameter && [...bare.slice(0, call.index).matchAll(declaration)].at(-1);
    if (!helper) throw new Error(`line ${lineOf(source, call.index)}: cannot read the path of this call`);
    helpers.push({ name: helper[1], method });
  }
  for (const { name, method } of helpers) {
    for (const call of bare.matchAll(new RegExp(String.raw`\b${name}\b`, 'g'))) {
      const start = firstArgument(bare, call.index + name.length);
      if (unread.has(start)) take(method, start);
    }
  }
  for (const start of unread) take(undefined, start);
  return operations;
}

/** The paths of the mapping annotation whose name ends at `index`; one empty path when it names none. */
function annotatedPaths(source, bare, index) {
  if (!/^\s*\(/.test(bare.slice(index))) return [''];
  const start = bare.indexOf('(', index);
  const end = behindBracket(bare, start);
  const paths = [];
  // The commas between the attributes, not those inside a list.
  const attributes = bare.slice(start + 1, end - 1).replace(/\{[^}]*\}/g, (list) => list.replaceAll(',', ';'));
  let from = start + 1;
  for (const attribute of attributes.split(',')) {
    const [, name = 'value'] = /^\s*(\w+)\s*=/.exec(attribute) ?? [];
    if (name === 'value' || name === 'path') {
      if (!/^(\s*\w+\s*=)?[\s"{;}]*$/.test(attribute)) throw new Error(`line ${lineOf(source, from)}: a path that is no plain string`);
      for (const [, text] of source.slice(from, from + attribute.length).matchAll(/"([^"]*)"/g)) paths.push(text);
    }
    from += attribute.length + 1;
  }
  return paths.length ? paths : [''];
}

/** `/a/{id:[0-9]{2}}/` as `/a/{}`. */
function withoutNames(mapped) {
  let depth = 0;
  let text = '';
  for (const character of mapped) {
    if (character === '{') text += depth++ === 0 ? '{}' : '';
    else if (character === '}') depth -= 1;
    else if (depth === 0) text += character;
  }
  return text.replace(/\/$/, '');
}

/** The operations that the controller in a Java source maps, as `GET /api/v1/a/{}`. */
export function mappedOperations(source) {
  const { bare } = outline(source);
  const controller = bare.search(/\b(?:class|interface|record)\s/);
  let prefixes = [''];
  const operations = [];
  for (const annotation of bare.matchAll(/@(Get|Post|Put|Patch|Delete|Request)Mapping\b/g)) {
    const paths = annotatedPaths(source, bare, annotation.index + annotation[0].length);
    if (annotation[1] !== 'Request') {
      const method = annotation[1].toUpperCase();
      for (const prefix of prefixes) for (const mapped of paths) operations.push(`${method} ${withoutNames(prefix + mapped)}`);
    } else if (annotation.index < controller) prefixes = paths;
    else throw new Error(`line ${lineOf(source, annotation.index)}: a @RequestMapping on a method, use @GetMapping or its like`);
  }
  return operations;
}

/** What `parse` finds in the files below `directory` whose name it accepts, in the order of their names. */
async function readAll(repoRoot, directory, name, parse) {
  const entries = await readdir(path.join(repoRoot, directory), { recursive: true });
  const files = entries.filter((entry) => name.test(entry)).map((entry) => `${directory}/${entry.replaceAll('\\', '/')}`);
  const found = files.sort().map(async (file) => {
    try {
      return parse(await readFile(path.join(repoRoot, file), 'utf8'), file);
    } catch (error) {
      throw new Error(`${file}: ${error.message}`, { cause: error });
    }
  });
  return (await Promise.all(found)).flat();
}

/** Reads the client and the controllers under `repoRoot` and names what the client calls and nobody maps. */
export async function checkClientOperations({ repoRoot }) {
  const operations = await readAll(repoRoot, CLIENT_DIR, /^(?!.*test\.ts$).*\.ts$/, (source, file) =>
    clientOperations(source).map((operation) => ({ ...operation, file })),
  );
  const services = await readdir(path.join(repoRoot, 'services'));
  const mappings = services.map((service) =>
    readAll(repoRoot, `services/${service}/src/main/java`, /Controller\.java$/, mappedOperations),
  );
  const mapped = new Set((await Promise.all(mappings)).flat());
  const mappedPaths = new Set([...mapped].map((operation) => operation.split(' ')[1]));
  const problems = operations
    .filter(({ method, path: called }) =>
      method ? !mapped.has(`${method} ${API_PREFIX}${called}`) : !mappedPaths.has(API_PREFIX + called),
    )
    .map(({ method, path: called, file, line }) => {
      const others = [...mapped].filter((operation) => operation.endsWith(` ${API_PREFIX}${called}`));
      const hint = others.length ? `, only ${others.map((operation) => operation.split(' ')[0]).join(' and ')}` : '';
      return `${file}:${line}: no controller maps ${method ?? 'the path'} ${called}${hint}`;
    });
  const called = new Set(operations.filter(({ method }) => method).map(({ method, path: name }) => `${method} ${name}`));
  return { problems, operationCount: called.size, mappingCount: mapped.size };
}

export const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

async function runCli() {
  let result;
  try {
    result = await checkClientOperations({ repoRoot: DEFAULT_REPO_ROOT });
  } catch (error) {
    console.error(`Client operation coverage could not read its sources: ${error.message}`);
    process.exitCode = 1;
    return;
  }
  for (const problem of result.problems) console.error(problem);
  if (result.problems.length) {
    console.error(
      'An app that is installed keeps calling the old path: map both in the service, or change the client if the path never worked.',
    );
    process.exitCode = 1;
    return;
  }
  // The CI gate reads this line (.github/ci-gate-policy.json): keep the format in step.
  console.log(
    `Client operation coverage passed: ${result.operationCount} operations of the shared client, each mapped by a controller (${result.mappingCount} mappings read).`,
  );
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  await runCli();
}
