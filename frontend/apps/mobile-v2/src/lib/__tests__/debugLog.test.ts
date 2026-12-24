import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = join(__dirname, '../../..');

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : sources(path);
    return /\.tsx?$/.test(name) && !/\.generated\.ts$/.test(name) ? [path] : [];
  });
}

/** Warnings about a failure stay; a line that only tells what the person pressed is for development. */
it('writes diagnostic lines in development builds only', () => {
  const offenders = [...sources(join(root, 'src')), ...sources(join(root, 'app'))].flatMap((path) => {
    const lines = readFileSync(path, 'utf8').split(/\r?\n/);
    return lines
      .map((line, index) => ({ line, index }))
      .filter(({ line, index }) => /\bconsole\.(log|info|debug)\(/.test(line) && !/if \(__DEV__\)/.test(lines[index - 1] ?? ''))
      .map(({ index }) => `${relative(root, path).replace(/\\/g, '/')}:${index + 1}`);
  });
  expect(offenders).toEqual([]);
});
