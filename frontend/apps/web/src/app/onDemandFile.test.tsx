import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { AppToaster } from '@/components/AppToaster';
import { reportFrontendError } from '@/observability/errorReporting';
import { newVersionOffered, offerReloadWhenGone } from './onDemandFile';

vi.mock('@/observability/errorReporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/observability/errorReporting')>()),
  reportFrontendError: vi.fn(),
}));

const NEW_VERSION =
  'A new version of Parkio is available. Reload the page to continue; anything typed on this page will be lost.';
const NOT_LOADED =
  'Part of Parkio could not be loaded. Check your connection; if it keeps failing, reload the page. Anything typed on this page will be lost.';
const goneFile = new TypeError(
  'Failed to fetch dynamically imported module: https://parkio.test/assets/sdkOnDemand-old.js',
);

let reload: ReturnType<typeof vi.fn>;
let fileCheck: MockInstance<typeof fetch>;

/**
 * jsdom has no pointer capture, and sonner's toast captures the pointer on every pointerdown, a press
 * on one of its own buttons included. Without these a press on "Reload" throws inside the page.
 */
const POINTER_CAPTURE = {
  setPointerCapture: () => undefined,
  releasePointerCapture: () => undefined,
  hasPointerCapture: () => false,
} as const;
let addedPointerCapture: (keyof typeof POINTER_CAPTURE)[] = [];

beforeEach(() => {
  addedPointerCapture = [];
  for (const [name, method] of Object.entries(POINTER_CAPTURE) as [keyof typeof POINTER_CAPTURE, () => unknown][]) {
    if (name in Element.prototype) continue;
    Object.defineProperty(Element.prototype, name, { configurable: true, writable: true, value: method });
    addedPointerCapture.push(name);
  }
  reload = vi.fn();
  vi.stubGlobal('location', { ...window.location, reload });
  fileCheck = vi.spyOn(globalThis, 'fetch');
  render(<AppToaster />);
});

afterEach(() => {
  act(() => {
    toast.dismiss();
  });
  vi.mocked(reportFrontendError).mockClear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const name of addedPointerCapture) {
    delete (Element.prototype as Partial<Record<keyof typeof POINTER_CAPTURE, unknown>>)[name];
  }
});

/**
 * Presses `button` and returns the errors the page raised meanwhile. Left to Vitest, such an error
 * fails the whole run as an unhandled error after the tests, named by none of them; collected here,
 * it fails this test.
 */
async function pressAndCollectPageErrors(button: HTMLElement): Promise<unknown[]> {
  const errors: unknown[] = [];
  const collect = (event: ErrorEvent) => {
    errors.push(event.error);
  };
  window.addEventListener('error', collect);
  try {
    await userEvent.click(button);
  } finally {
    window.removeEventListener('error', collect);
  }
  return errors;
}

/** Lets the file check answer, then sonner add a toast: it does so in a timer of its own. */
async function settled() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('offerReloadWhenGone (WX-28)', () => {
  it('fails the call at once, then offers the reload, never does it, when the server says the file is gone', async () => {
    let answer: (response: Response) => void = () => {};
    fileCheck.mockReturnValueOnce(new Promise<Response>((resolve) => (answer = resolve)));

    // The call fails before the server has answered the check.
    await expect(offerReloadWhenGone(() => Promise.reject(goneFile))).rejects.toBe(goneFile);
    expect(reportFrontendError).toHaveBeenCalledWith(goneFile, {
      source: 'sdk.on-demand-load',
      chunkError: true,
    });
    expect(fileCheck).toHaveBeenCalledWith(
      'https://parkio.test/assets/sdkOnDemand-old.js',
      expect.objectContaining({ method: 'HEAD', cache: 'no-store' }),
    );
    answer(new Response(null, { status: 404 }));

    expect(await screen.findByText(NEW_VERSION)).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    expect(await pressAndCollectPageErrors(screen.getByRole('button', { name: 'Reload' }))).toEqual([]);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('offers it when the browser names no file (WebKit), without claiming a new version', async () => {
    const webkit = new TypeError('Importing a module script failed.');

    await expect(offerReloadWhenGone(() => Promise.reject(webkit))).rejects.toBe(webkit);

    expect(await screen.findByText(NOT_LOADED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    expect(screen.queryByText(NEW_VERSION)).not.toBeInTheDocument();
    // The caller still says what did not happen.
    await expect(newVersionOffered(webkit)).resolves.toBe(false);
    expect(fileCheck).not.toHaveBeenCalled();
  });

  it('passes a failed request on with a report alone: the next call asks again', async () => {
    fileCheck.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await expect(offerReloadWhenGone(() => Promise.reject(goneFile))).rejects.toBe(goneFile);
    await settled();

    expect(fileCheck).toHaveBeenCalledTimes(1);
    expect(reportFrontendError).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NEW_VERSION)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_LOADED)).not.toBeInTheDocument();
  });

  it('asks nothing while offline, and nothing about an error that is no file of the app', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    await expect(offerReloadWhenGone(() => Promise.reject(goneFile))).rejects.toBe(goneFile);
    online.mockReturnValue(true);
    const refused = new Error('Request failed with status code 500');
    await expect(offerReloadWhenGone(() => Promise.reject(refused))).rejects.toBe(refused);
    await settled();

    expect(fileCheck).not.toHaveBeenCalled();
    expect(reportFrontendError).toHaveBeenCalledWith(refused, { source: 'sdk.on-demand-load', chunkError: false });
    expect(screen.queryByText(NEW_VERSION)).not.toBeInTheDocument();
    expect(screen.queryByText(NOT_LOADED)).not.toBeInTheDocument();
  });

  it('answers with what the load gives', async () => {
    await expect(offerReloadWhenGone(() => Promise.resolve('client'))).resolves.toBe('client');
    expect(reportFrontendError).not.toHaveBeenCalled();
  });
});
