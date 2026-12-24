import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';

const APP = join(__dirname, '../..');

export interface SourceFile {
  /** From the app's folder, with forward slashes. */
  file: string;
  text: string;
}

export interface JsxElement {
  /** `src/…/File.tsx:12`. */
  at: string;
  file: string;
  tag: string;
  /** The value of each attribute as it is written; '' for one without a value. */
  attributes: Readonly<Record<string, string>>;
  hasChildren: boolean;
}

/** Everything the app is made of, without its tests. */
export function appSources(): SourceFile[] {
  const walk = (folder: string): string[] =>
    readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      if (statSync(path).isDirectory()) return name === '__tests__' ? [] : walk(path);
      return /\.tsx?$/.test(name) ? [path] : [];
    });
  return [...walk(join(APP, 'src')), ...walk(join(APP, 'app'))].map((path) => ({
    file: relative(APP, path).replaceAll('\\', '/'),
    text: readFileSync(path, 'utf8'),
  }));
}

/** Every element that the app's sources write in JSX. */
export function appElements(): JsxElement[] {
  return appSources()
    .filter(({ file }) => file.endsWith('.tsx'))
    .flatMap(({ file, text }) => {
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
      const found: JsxElement[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
          const attributes: Record<string, string> = {};
          for (const attribute of node.attributes.properties) {
            if (ts.isJsxAttribute(attribute)) {
              attributes[attribute.name.getText()] = attribute.initializer?.getText() ?? '';
            }
          }
          found.push({
            at: `${file}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`,
            file,
            tag: node.tagName.getText(),
            attributes,
            hasChildren: ts.isJsxOpeningElement(node),
          });
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    });
}
