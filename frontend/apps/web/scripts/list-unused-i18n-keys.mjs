/**
 * Lists the web catalogue keys that no source file can reach.
 *
 *   node scripts/list-unused-i18n-keys.mjs            the list, for reading
 *   node scripts/list-unused-i18n-keys.mjs --json     the same, for a program
 *
 * It reads the string literals and template literals of the app's sources, not only `t(...)`
 * calls: keys also travel through tables, props and helpers. A template such as
 * `municipal.access.${value}` reaches every key it can spell, so a key built at run time is never
 * listed as unused. A helper that joins its parameter and a value (`${group}.${value}`) reaches the
 * groups its callers pass. A plural key is reached through its base ("minutesLeft" for
 * "minutesLeft_one").
 *
 * The report is a list of candidates, not a gate. It leaves three groups for a person to judge:
 * keys whose name appears only in files that work with other namespaces, keys of one word that only
 * match a bare word in a file without a namespace, and templates that do not say which keys they
 * reach.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const webRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localesRoot = path.join(webRoot, 'src/i18n/locales');
const sourceRoots = [path.join(webRoot, 'src'), path.resolve(webRoot, '../../packages')];
const testRoots = ['src', 'e2e', 'e2e-real', 'a11y', 'acceptance'].map((dir) => path.join(webRoot, dir));

const PLURAL_SUFFIX = /_(?:zero|one|two|few|many|other)$/;
const KEY_TEXT = /^[\w.:-]*$/;
/** Stands for a `${...}` whose value the script does not know. */
const HOLE = '\u0000';

const relative = (file) => path.relative(webRoot, file).replaceAll('\\', '/');
const isTest = (file) => /\.(?:test|spec|a11y|cxf11)\.tsx?$|\/(?:__tests__|test)\//.test(relative(file));

function sourceFiles(root) {
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'node_modules' || entry.name === 'dist') return [];
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : [];
  });
}

/** Every key of the Turkish and English catalogues, as "namespace:path"; an array is one key. */
function catalogueKeys() {
  const keys = new Set();
  const walk = (node, namespace, prefix) => {
    for (const [name, value] of Object.entries(node)) {
      const key = prefix ? `${prefix}.${name}` : name;
      if (value && typeof value === 'object' && !Array.isArray(value)) walk(value, namespace, key);
      else keys.add(`${namespace}:${key}`);
    }
  };
  for (const locale of ['tr', 'en']) {
    for (const file of fs.readdirSync(path.join(localesRoot, locale)).filter((name) => name.endsWith('.json'))) {
      walk(JSON.parse(fs.readFileSync(path.join(localesRoot, locale, file), 'utf8')), path.basename(file, '.json'), '');
    }
  }
  return [...keys].sort();
}

/** The key-shaped literals and templates of one file, and the namespaces it names. */
function readSource(file, namespaces) {
  const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const literals = new Set();
  const templates = new Map();
  const joins = [];
  const constants = new Map();
  const named = new Set();

  const collectConstants = (node) => {
    if (
      (ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)) &&
      ts.isIdentifier(node.name)
    ) {
      // A name declared more than once in the file is not resolved: scopes are not followed.
      const value = node.initializer && ts.isStringLiteralLike(node.initializer) ? node.initializer.text : HOLE;
      const fixed = ts.isVariableDeclaration(node) && (node.parent.flags & ts.NodeFlags.Const) !== 0;
      constants.set(node.name.text, fixed && !constants.has(node.name.text) ? value : HOLE);
    }
    ts.forEachChild(node, collectConstants);
  };
  collectConstants(source);

  /** The text of an expression, with a hole for each part that is not known here. */
  const textOf = (node) => {
    if (ts.isParenthesizedExpression(node)) return textOf(node.expression);
    if (ts.isStringLiteralLike(node)) return node.text;
    if (ts.isIdentifier(node)) return constants.get(node.text) ?? HOLE;
    if (ts.isTemplateExpression(node)) {
      return node.head.text + node.templateSpans.map((span) => textOf(span.expression) + span.literal.text).join('');
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
      return textOf(node.left) + textOf(node.right);
    }
    return HOLE;
  };
  const add = (text, node) => {
    if (!KEY_TEXT.test(text.replaceAll(HOLE, ''))) return;
    if (!text.includes(HOLE)) literals.add(text);
    else {
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
      if (!templates.has(text)) templates.set(text, line);
      if (text === `${HOLE}.${HOLE}` && ts.isTemplateExpression(node)) {
        joins.push({ line, ...joinedParameter(node.templateSpans[0].expression) });
      }
    }
  };

  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node)) add(node.text, node);
    else if (ts.isTemplateExpression(node) || ts.isBinaryExpression(node)) add(textOf(node), node);
    if (ts.isCallExpression(node) && /(?:^|\.)(?:useTranslation|getFixedT)$/.test(node.expression.getText())) {
      const names = (argument) => {
        if (ts.isStringLiteralLike(argument)) named.add(argument.text);
        ts.forEachChild(argument, names);
      };
      node.arguments.forEach(names);
    }
    if (
      ts.isPropertyAssignment(node) &&
      node.name.getText() === 'ns' &&
      ts.isStringLiteralLike(node.initializer)
    ) {
      named.add(node.initializer.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);

  return {
    file,
    source,
    literals,
    templates,
    joins,
    namespaces: new Set([...named].filter((name) => namespaces.has(name))),
  };
}

/** The strings of a literal or of an array of literals; null when any part is not a literal. */
function literalStrings(node) {
  if (ts.isStringLiteralLike(node)) return [node.text];
  if (!ts.isArrayLiteralExpression(node)) return null;
  const parts = node.elements.map(literalStrings);
  return parts.includes(null) ? null : parts.flat();
}

/** The named function whose parameter (or an item of it) the expression is, if there is one. */
function joinedParameter(expression) {
  if (!ts.isIdentifier(expression)) return {};
  let name = expression.text;
  for (let node = expression.parent; node; node = node.parent) {
    if (
      ts.isForOfStatement(node) &&
      ts.isVariableDeclarationList(node.initializer) &&
      node.initializer.declarations[0].name.getText() === name &&
      ts.isIdentifier(node.expression)
    ) {
      name = node.expression.text;
    }
    if (ts.isFunctionDeclaration(node) && node.name) {
      const index = node.parameters.findIndex((parameter) => parameter.name.getText() === name);
      return index < 0 ? {} : { helper: node.name.text, index, fallback: node.parameters[index].initializer };
    }
  }
  return {};
}

/** The groups the callers of a joining helper pass, and whether every caller's group is known. */
function joinedGroups({ helper, index, fallback }, sources) {
  if (!helper) return { groups: [], known: false };
  const groups = new Set();
  let known = true;
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === helper) {
      const argument = node.arguments[index] ?? fallback;
      const values = argument ? literalStrings(argument) : null;
      if (values) values.forEach((value) => groups.add(value));
      else known = false;
    }
    ts.forEachChild(node, visit);
  };
  sources.forEach(({ source }) => visit(source));
  return { groups: [...groups], known };
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const toPattern = (template) => new RegExp(`^${template.split(HOLE).map(escape).join('[\\w.-]+')}$`);
const show = (template) => template.replaceAll(HOLE, '${…}');
const staticLetters = (template) => template.replace(/[^A-Za-z]/g, '').length;

export function analyse() {
  const keys = catalogueKeys();
  const namespaces = new Set(keys.map((key) => key.split(':')[0]));
  const sources = sourceRoots
    .flatMap(sourceFiles)
    .filter((file) => !isTest(file))
    .map((file) => readSource(file, namespaces));
  const tests = testRoots
    .flatMap(sourceFiles)
    .filter((file) => isTest(file) || !file.startsWith(path.join(webRoot, 'src')))
    .map((file) => ({ file, text: fs.readFileSync(file, 'utf8') }));

  const patterns = [];
  const shortTemplates = [];
  for (const { file, templates, joins, namespaces: own } of sources) {
    for (const join of joins) {
      const at = `${relative(file)}:${join.line}`;
      const { groups, known } = joinedGroups(join, sources);
      if (!known) shortTemplates.push({ template: '${…}.${…}', at });
      for (const group of groups) {
        const template = `${group}.${HOLE}`;
        patterns.push({ template: show(template), at, own, test: toPattern(template) });
      }
    }
    for (const [template, line] of templates) {
      if (template === `${HOLE}.${HOLE}`) continue;
      const entry = { template: show(template), at: `${relative(file)}:${line}`, own };
      if (staticLetters(template) >= 3 && /[.:]/.test(template)) patterns.push({ ...entry, test: toPattern(template) });
      // Without a separator or enough letters it says nothing; worth a look only near translations.
      else if (own.size > 0 && /[.:]/.test(template)) shortTemplates.push(entry);
    }
  }

  const unused = [];
  const otherNamespaceOnly = [];
  const bareWordOnly = [];
  const throughTemplate = new Map();
  for (const key of keys) {
    const [namespace, name] = key.split(':');
    const names = [...new Set([name, name.replace(PLURAL_SUFFIX, '')])];
    const qualified = names.map((form) => `${namespace}:${form}`);
    const direct = sources.filter(
      ({ literals }) => names.some((form) => literals.has(form)) || qualified.some((form) => literals.has(form)),
    );
    // A file that names no namespace is a helper: the key's namespace comes from its caller.
    const reaches = (source, isQualified) =>
      isQualified || source.namespaces.size === 0 || source.namespaces.has(namespace);
    const isQualified = (source) => qualified.some((form) => source.literals.has(form));
    const reaching = direct.filter((source) => reaches(source, isQualified(source)));
    // "type" or "loading" in such a helper is most often not a key at all.
    const isBareWord =
      !name.includes('.') && reaching.every((source) => !isQualified(source) && source.namespaces.size === 0);
    if (reaching.length > 0 && !isBareWord) continue;

    const built = patterns.filter(
      ({ test, own }) =>
        qualified.some((form) => test.test(form)) ||
        (names.some((form) => test.test(form)) && (own.size === 0 || own.has(namespace))),
    );
    if (built.length > 0) {
      for (const { template, at } of built) {
        const id = `${template}  ${at}`;
        throughTemplate.set(id, [...(throughTemplate.get(id) ?? []), key]);
      }
      continue;
    }

    const inTests = tests
      .filter(({ text }) => [...names, ...qualified].some((form) => text.includes(`'${form}'`)))
      .map(({ file }) => relative(file));
    if (reaching.length > 0) {
      bareWordOnly.push({ key, seenIn: reaching.map(({ file }) => relative(file)), inTests });
    } else if (direct.length > 0) {
      otherNamespaceOnly.push({ key, seenIn: direct.map(({ file }) => relative(file)), inTests });
    } else {
      unused.push({ key, inTests });
    }
  }
  return {
    total: keys.length,
    unused,
    otherNamespaceOnly,
    bareWordOnly,
    throughTemplate: Object.fromEntries(throughTemplate),
    shortTemplates: shortTemplates.map(({ template, at }) => ({ template, at })),
  };
}

function print(report) {
  const tests = ({ inTests }) => (inTests.length > 0 ? `  (tests: ${inTests.join(', ')})` : '');
  console.log(`${report.total} keys, ${report.unused.length} unused\n`);
  for (const entry of report.unused) console.log(`${entry.key}${tests(entry)}`);
  console.log(`\nNamed only in files of other namespaces, check by hand: ${report.otherNamespaceOnly.length}`);
  for (const entry of report.otherNamespaceOnly) {
    console.log(`${entry.key}  <- ${entry.seenIn.join(', ')}${tests(entry)}`);
  }
  console.log(`\nMatched only by a bare word in files without a namespace, check by hand: ${report.bareWordOnly.length}`);
  for (const entry of report.bareWordOnly) {
    console.log(`${entry.key}  <- ${entry.seenIn.slice(0, 3).join(', ')}${entry.seenIn.length > 3 ? ', …' : ''}${tests(entry)}`);
  }
  console.log(`\nReached only through a template, never listed as unused:`);
  for (const [template, keys] of Object.entries(report.throughTemplate)) {
    console.log(`${template}  (${keys.length})`);
  }
  console.log(`\nTemplates that do not say which keys they reach, check by hand: ${report.shortTemplates.length}`);
  for (const { template, at } of report.shortTemplates) console.log(`${template}  ${at}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const report = analyse();
  if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else print(report);
}
