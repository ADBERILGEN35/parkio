import { afterAll, describe, expect, it, vi } from 'vitest';
import type { AxiosProgressEvent } from 'axios';

/**
 * A browser's upload (D-X3, E2E-WC-42): axios picks its XMLHttpRequest adapter when the runtime has
 * one, as every browser and React Native do, and so the photo upload reports the bytes sent and
 * stops when its AbortSignal fires. axios decides this when it loads, so the stand-in for the
 * browser's XMLHttpRequest is installed before anything imports it.
 */
const xhr = vi.hoisted(() => {
  type Listener = (event: { loaded: number; total: number; lengthComputable: boolean }) => void;
  class FakeXhr {
    static last: FakeXhr | null = null;
    readonly upload = {
      listeners: new Map<string, Listener[]>(),
      addEventListener(type: string, listener: Listener) {
        this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
      },
      removeEventListener() {},
    };
    readyState = 0;
    status = 0;
    statusText = '';
    responseText = '';
    response: unknown = null;
    responseType = '';
    timeout = 0;
    withCredentials = false;
    method = '';
    url = '';
    headers: Record<string, string> = {};
    body: unknown = null;
    aborted = false;
    onreadystatechange: (() => void) | null = null;
    onloadend: (() => void) | null = null;
    onabort: (() => void) | null = null;
    onerror: (() => void) | null = null;
    ontimeout: (() => void) | null = null;
    constructor() {
      FakeXhr.last = this;
    }
    open(method: string, url: string) {
      this.method = method;
      this.url = url;
      this.readyState = 1;
    }
    setRequestHeader(name: string, value: string) {
      this.headers[name.toLowerCase()] = value;
    }
    addEventListener() {}
    removeEventListener() {}
    getAllResponseHeaders() {
      return 'content-type: application/json\r\n';
    }
    send(body: unknown) {
      this.body = body;
    }
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
    /** The browser reports `loaded` of `total` bytes sent. */
    progress(loaded: number, total: number) {
      for (const listener of this.upload.listeners.get('progress') ?? []) listener({ loaded, total, lengthComputable: true });
    }
    /** The server answers. */
    respond(status: number, body: unknown) {
      this.status = status;
      this.statusText = 'Created';
      this.responseText = JSON.stringify(body);
      this.response = this.responseText;
      this.readyState = 4;
      this.onloadend?.();
    }
  }
  const original = globalThis.XMLHttpRequest;
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeXhr;
  return { FakeXhr, original };
});

const { createApiClient } = await import('./client');
const { createMediaApi } = await import('./media');
const { MemoryTokenStorage } = await import('./token-storage');
const { CancellationError } = await import('./sdk-errors');

afterAll(() => {
  (globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = xhr.original;
});

const mediaApi = createMediaApi(
  createApiClient({ baseURL: 'http://api.test/api/v1', tokenStorage: new MemoryTokenStorage() }),
);
const photo = () => new File([Uint8Array.from([1, 2, 3])], 'spot.jpg', { type: 'image/jpeg' });

/** The request once the client has sent its body. */
async function sent() {
  await vi.waitFor(() => {
    expect(xhr.FakeXhr.last).not.toBeNull();
    expect(xhr.FakeXhr.last!.body).not.toBeNull();
  });
  return xhr.FakeXhr.last!;
}

describe('mediaApi.uploadMedia in a browser (XMLHttpRequest)', () => {
  it('reports the bytes sent and answers with the stored photo', async () => {
    xhr.FakeXhr.last = null;
    const progress: { loaded: number; total: number | undefined }[] = [];
    const upload = mediaApi.uploadMedia(photo(), 'key-xhr-1', {
      onUploadProgress: (event: AxiosProgressEvent) => progress.push({ loaded: event.loaded, total: event.total }),
    });
    const request = await sent();

    expect(request.method).toBe('POST');
    expect(request.url).toBe('http://api.test/api/v1/media/upload');
    expect(request.headers['idempotency-key']).toBe('key-xhr-1');
    request.progress(1, 3);
    request.progress(3, 3);
    request.respond(201, { mediaId: 'b7e486a0-0000-0000-0000-0000000000aa', status: 'READY' });

    await expect(upload).resolves.toMatchObject({ mediaId: 'b7e486a0-0000-0000-0000-0000000000aa' });
    expect(progress).toEqual([
      { loaded: 1, total: 3 },
      { loaded: 3, total: 3 },
    ]);
  });

  it('stops the request when its AbortSignal fires and rejects as a cancellation', async () => {
    xhr.FakeXhr.last = null;
    const controller = new AbortController();
    const upload = mediaApi.uploadMedia(photo(), 'key-xhr-2', { signal: controller.signal });
    const request = await sent();
    request.progress(1, 3);

    controller.abort();

    const failure = await upload.then(
      () => null,
      (error: unknown) => error,
    );
    expect(request.aborted).toBe(true);
    expect(failure).toBeInstanceOf(CancellationError);
  });

  it('goes through XMLHttpRequest even when the client sends its other calls with fetch', async () => {
    xhr.FakeXhr.last = null;
    const client = createApiClient({ baseURL: 'http://api.test/api/v1', tokenStorage: new MemoryTokenStorage() });
    client.defaults.adapter = 'fetch';
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('the upload must not use fetch'));
    try {
      const upload = createMediaApi(client).uploadMedia(photo(), 'key-xhr-3');
      const request = await sent();
      request.respond(201, { mediaId: 'b7e486a0-0000-0000-0000-0000000000ab', status: 'READY' });

      await expect(upload).resolves.toMatchObject({ mediaId: 'b7e486a0-0000-0000-0000-0000000000ab' });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
