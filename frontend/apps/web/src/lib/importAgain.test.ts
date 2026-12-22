import { describe, expect, it, vi } from 'vitest';
import { importAgain } from './importAgain';

const FILE = 'https://app.test/assets/Part.js';
const failure = (address: string) => new TypeError(`Failed to fetch dynamically imported module: ${address}`);

describe('importAgain', () => {
  it('imports the file once when it arrives', async () => {
    const importAddress = vi.fn();
    await expect(importAgain(async () => 'part', importAddress)).resolves.toBe('part');
    expect(importAddress).not.toHaveBeenCalled();
  });

  it('asks under a new address each time, as Chromium never asks for a failed one again', async () => {
    const importAddress = vi.fn(async () => 'part');
    const load = () => Promise.reject(failure(FILE));
    await expect(importAgain<string>(load, importAddress)).resolves.toBe('part');
    await importAgain<string>(load, importAddress);

    const [[first], [second]] = importAddress.mock.calls as unknown as [[string], [string]];
    expect(first).toMatch(/^https:\/\/app\.test\/assets\/Part\.js\?again=\d+$/);
    expect(second).not.toBe(first);
  });

  it('passes on the failure of the second request', async () => {
    const again = failure(`${FILE}?again=9`);
    await expect(importAgain(() => Promise.reject(failure(FILE)), () => Promise.reject(again))).rejects.toBe(again);
  });

  it.each([
    ['names no file', new TypeError('Importing a module script failed.')],
    ['names a stylesheet', new Error('Unable to preload CSS for /assets/part.css')],
  ])('passes on an error that %s', async (_case, error) => {
    const importAddress = vi.fn();
    await expect(importAgain(() => Promise.reject(error), importAddress)).rejects.toBe(error);
    expect(importAddress).not.toHaveBeenCalled();
  });
});
