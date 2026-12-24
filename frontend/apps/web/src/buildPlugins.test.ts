import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const app = resolve(__dirname, '..');
const read = (path: string) => readFileSync(resolve(app, path), 'utf8').replace(/\r\n/g, '\n');

/** The names of the plugins that a text calls, or defines, at the start of a line. */
const namesIn = (text: string, line: RegExp) => [...text.matchAll(line)].map(([, name]) => name).sort();

describe('the plugins of the web build', () => {
  it('are all in use: each is tested by itself, and no other test would miss one', () => {
    const written = readdirSync(resolve(app, 'vite-plugins')).flatMap((file) =>
      namesIn(read(`vite-plugins/${file}`), /^export function (\w+Plugin)\(/gm),
    );
    const [, list] = /\n {2}plugins: \[\n([\s\S]*?)\n {2}\],\n/.exec(read('vite.config.ts')) ?? [];

    expect(written).toEqual(expect.arrayContaining(['brotliAssetsPlugin', 'exploreListPlugin']));
    expect(namesIn(list, /^ {4}(\w+Plugin)\(/gm)).toEqual(written.sort());
  });
});
