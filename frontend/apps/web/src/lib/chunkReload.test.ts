import { afterEach, describe, expect, it, vi } from 'vitest';
import { failedFileState } from './chunkReload';

const failedImport = new TypeError('Failed to fetch dynamically imported module: /assets/en-old.js');
const timeout = Object.getOwnPropertyDescriptor(AbortSignal, 'timeout');

afterEach(() => {
  if (timeout) Object.defineProperty(AbortSignal, 'timeout', timeout);
  vi.restoreAllMocks();
});

describe('failedFileState', () => {
  it('still asks the server on a browser without AbortSignal.timeout (before Safari 16)', async () => {
    Reflect.deleteProperty(AbortSignal, 'timeout');
    expect('timeout' in AbortSignal).toBe(false);
    const check = vi.spyOn(globalThis, 'fetch');

    check.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(failedFileState(failedImport)).resolves.toBe('gone');
    check.mockResolvedValueOnce(new Response(null, { status: 200 }));
    await expect(failedFileState(failedImport)).resolves.toBe('failed');
    expect(check).toHaveBeenCalledWith('/assets/en-old.js', expect.objectContaining({ method: 'HEAD', signal: undefined }));
  });
});
