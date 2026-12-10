import { afterEach, describe, expect, it, vi } from 'vitest';
import { failedFileState } from './chunkReload';

const failedImport = new TypeError('Failed to fetch dynamically imported module: /assets/en-old.js');
const timeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');

afterEach(() => {
  if (timeout) Object.defineProperty(AbortSignal, 'timeout', timeout);
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('failedFileState', () => {
  it('asks the server, with its 3 s limit, on a browser without AbortSignal.timeout (before Safari 16)', async () => {
    Reflect.deleteProperty(AbortSignal, 'timeout');
    expect('timeout' in AbortSignal).toBe(false);
    const check = vi.spyOn(globalThis, 'fetch');

    check.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(failedFileState(failedImport)).resolves.toBe('gone');
    check.mockResolvedValueOnce(new Response(null, { status: 410 }));
    await expect(failedFileState(failedImport)).resolves.toBe('gone');
    check.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(failedFileState(failedImport)).resolves.toBe('failed');
    check.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(failedFileState(failedImport)).resolves.toBe('failed');
    expect(check).toHaveBeenCalledWith('/assets/en-old.js', expect.objectContaining({ method: 'HEAD', cache: 'no-store' }));

    // No answer: 'failed' once the 3 s are up, not a check that keeps the start-up waiting.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    check.mockReturnValueOnce(new Promise<Response>(() => {}));
    const state = failedFileState(failedImport);
    let settled = false;
    void state.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await expect(state).resolves.toBe('failed');
  });

  it('answers unknown for an error that names no file, without asking', async () => {
    const check = vi.spyOn(globalThis, 'fetch');
    await expect(failedFileState(new TypeError('Importing a module script failed.'))).resolves.toBe('unknown');
    expect(check).not.toHaveBeenCalled();
  });
});
