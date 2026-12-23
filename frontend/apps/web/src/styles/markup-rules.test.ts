import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

/**
 * Rules for the markup of every component that neither the type check nor axe covers, read from the source with the
 * TypeScript parser.
 */
const FRONTEND = resolve(__dirname, '../../../..');
const SOURCE_ROOTS = [resolve(__dirname, '..'), join(FRONTEND, 'packages/ui/src')];

function componentFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : componentFiles(path);
    return entry.name.endsWith('.tsx') && !entry.name.endsWith('.test.tsx') ? [path] : [];
  });
}

interface HtmlElement {
  tag: string;
  /** The source text of an attribute's value, `true` without one; the class names of named constants are filled in. */
  attributes: Map<string, string>;
  place: string;
}

/** Every HTML element that the components write, in the order of the files. */
function htmlElements(): HtmlElement[] {
  return SOURCE_ROOTS.flatMap(componentFiles).flatMap((path) => {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
    const constants = new Map<string, string>();
    for (const statement of source.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const { name, initializer } of statement.declarationList.declarations) {
        if (ts.isIdentifier(name) && initializer) constants.set(name.text, initializer.getText(source));
      }
    }
    const found: HtmlElement[] = [];
    const visit = (node: ts.Node) => {
      if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ts.isIdentifier(node.tagName)) {
        const tag = node.tagName.text;
        if (tag === tag.toLowerCase()) {
          const attributes = new Map<string, string>();
          for (const attribute of node.attributes.properties) {
            if (!ts.isJsxAttribute(attribute)) continue;
            const value = attribute.initializer?.getText(source) ?? 'true';
            attributes.set(
              attribute.name.getText(source),
              value.replace(/\b[A-Za-z_]\w*\b/g, (word) => constants.get(word) ?? word),
            );
          }
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
          found.push({ tag, attributes, place: `${relative(FRONTEND, path).replaceAll('\\', '/')}:${line + 1}` });
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  });
}

const elements = htmlElements();
const places = (offenders: HtmlElement[]) => offenders.map(({ tag, place }) => `${place} <${tag}>`);

describe('markup rules', () => {
  it('reads the elements of the app and of the shared UI package', () => {
    expect(elements.length).toBeGreaterThan(1000);
    expect(elements.some(({ place }) => place.startsWith('packages/ui/src/'))).toBe(true);
  });

  /**
   * The fill of a field is the colour around it or close to it, so only the edge shows where to type: a border in the
   * token made for it, which a contrast theme keeps as well (AY-4, AY-10).
   */
  it('draws the edge of every field in the colour for edges', () => {
    const classes = ({ attributes }: HtmlElement) => attributes.get('className') ?? '';
    const fields = elements.filter(
      (element) =>
        ['input', 'select', 'textarea'].includes(element.tag) &&
        // The browser draws these itself.
        !/checkbox|radio|file|hidden/.test(element.attributes.get('type') ?? '') &&
        !element.attributes.has('hidden') &&
        !/\bsr-only\b/.test(classes(element)),
    );
    expect(fields.length).toBeGreaterThan(10);
    expect(places(fields.filter((field) => !/(?<![\w:-])border-control-border(?![\w/-])/.test(classes(field))))).toEqual([]);
  });

  /**
   * `display: none` takes a live region out of the page: its first text then arrives together with the region, and many
   * screen readers stay silent. `empty:sr-only` keeps it (AY-13).
   */
  it('keeps an empty live region in the page', () => {
    const live = elements.filter(
      ({ attributes }) => /status|alert|log/.test(attributes.get('role') ?? '') || attributes.has('aria-live'),
    );
    expect(live.length).toBeGreaterThan(10);
    expect(places(live.filter(({ attributes }) => /empty:hidden/.test(attributes.get('className') ?? '')))).toEqual([]);
  });

  /**
   * ARIA does not let a paragraph, a plain div or span, or text-level elements carry a name: a screen reader ignores
   * it, or reads it in place of the text (AY-14).
   */
  it('gives no name to an element that may not carry one', () => {
    const nameless = new Set(['b', 'code', 'dd', 'del', 'div', 'dt', 'em', 'i', 'ins', 'mark', 'p', 'pre', 'small', 'span', 'strong', 'sub', 'sup', 'time']);
    const named = elements.filter(
      ({ tag, attributes }) =>
        nameless.has(tag) && !attributes.has('role') && (attributes.has('aria-label') || attributes.has('aria-labelledby')),
    );
    expect(places(named)).toEqual([]);
  });
});
