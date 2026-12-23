import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { importAgain, importNamed, importUnlessStuck } from './importAgain';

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

  it('passes on the first failure, which names the file, when the second request fails too', async () => {
    const first = failure(FILE);
    await expect(
      importAgain(() => Promise.reject(first), (address) => Promise.reject(failure(address))),
    ).rejects.toBe(first);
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

describe('importNamed', () => {
  const failed = () => Promise.reject(failure(FILE));

  it('gives the export of a file that arrives', async () => {
    await expect(importNamed(async () => ({ Part: 'part' }), 'Part')).resolves.toBe('part');
  });

  it.each([
    ['under its own name', { Part: 'part' }],
    // What Rollup makes of a file that other files import from: `export { helper as a, page as c }`.
    ['in the part of the file that keeps the names', { a: () => 'helper', b: null, c: { Part: 'part' } }],
  ])('finds the export of the file asked for again %s', async (_case, file) => {
    await expect(importNamed(failed, 'Part', async () => file)).resolves.toBe('part');
  });

  it('passes on the first failure when the file asked for again does not have the export', async () => {
    const first = failure(FILE);
    await expect(
      importNamed(() => Promise.reject(first), 'Part', async () => ({ a: () => 'helper' })),
    ).rejects.toBe(first);
  });
});

describe('importUnlessStuck', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A request that the test answers. */
  function request() {
    let answer!: (part: string) => void;
    let fail!: (error: unknown) => void;
    const promise = new Promise<string>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
    return { promise, answer, fail };
  }

  it('sends one request when the file arrives in time', async () => {
    const importAddress = vi.fn();
    const first = request();
    const part = importUnlessStuck(() => first.promise, FILE, 4_000, importAddress);
    await vi.advanceTimersByTimeAsync(3_999);
    first.answer('part');

    await expect(part).resolves.toBe('part');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(importAddress).not.toHaveBeenCalled();
  });

  it('asks under a new address when the first request gets no answer', async () => {
    const importAddress = vi.fn(async () => 'part');
    const part = importUnlessStuck(() => request().promise, FILE, 4_000, importAddress);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(importAddress).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);

    await expect(part).resolves.toBe('part');
    expect(importAddress).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^https:\/\/app\.test\/assets\/Part\.js\?again=\d+$/),
    );
  });

  it.each([
    ['first', 'second'],
    ['second', 'first'],
  ] as const)('takes the answer of the %s request when the %s one fails', async (answered, failing) => {
    const requests = { first: request(), second: request() };
    const part = importUnlessStuck(() => requests.first.promise, FILE, 4_000, () => requests.second.promise);
    await vi.advanceTimersByTimeAsync(4_000);
    // An error that names no file is not asked for again by itself.
    requests[failing].fail(new TypeError('Importing a module script failed.'));
    await vi.advanceTimersByTimeAsync(0);
    requests[answered].answer('part');

    await expect(part).resolves.toBe('part');
  });

  it('fails at once when the only request fails', async () => {
    const importAddress = vi.fn();
    const error = new TypeError('Importing a module script failed.');
    await expect(importUnlessStuck(() => Promise.reject(error), FILE, 4_000, importAddress)).rejects.toBe(error);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(importAddress).not.toHaveBeenCalled();
  });

  it('fails when both requests have failed', async () => {
    const [first, second] = [request(), request()];
    const outcome = importUnlessStuck(() => first.promise, FILE, 4_000, () => second.promise).catch(String);
    await vi.advanceTimersByTimeAsync(4_000);
    first.fail(new TypeError('Importing a module script failed.'));
    await vi.advanceTimersByTimeAsync(0);
    second.fail(failure(FILE));
    await expect(outcome).resolves.toContain('Failed to fetch');
  });
});
