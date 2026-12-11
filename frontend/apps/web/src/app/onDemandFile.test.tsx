import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';
import { AppToaster } from '@/components/AppToaster';
import { reportFrontendError } from '@/observability/errorReporting';
import { offerReloadWhenGone } from './onDemandFile';

vi.mock('@/observability/errorReporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/observability/errorReporting')>()),
  reportFrontendError: vi.fn(),
}));

const NEW_VERSION =
  'A new version of Parkio is available. Reload the page to continue; anything typed on this page will be lost.';
const goneFile = new TypeError(
  'Failed to fetch dynamically imported module: https://parkio.test/assets/sdkOnDemand-old.js',
);

let reload: ReturnType<typeof vi.fn>;
let fileCheck: MockInstance<typeof fetch>;

beforeEach(() => {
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
});

/** Lets sonner add a toast: it does so in a timer of its own. */
async function toastsSettled() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

describe('offerReloadWhenGone (WX-28)', () => {
  it('offers the reload, never does it, when the file is gone after a release, and still fails the call', async () => {
    fileCheck.mockResolvedValueOnce(new Response(null, { status: 404 }));

    await expect(offerReloadWhenGone(() => Promise.reject(goneFile))).rejects.toBe(goneFile);

    expect(fileCheck).toHaveBeenCalledWith(
      'https://parkio.test/assets/sdkOnDemand-old.js',
      expect.objectContaining({ method: 'HEAD', cache: 'no-store' }),
    );
    expect(reportFrontendError).toHaveBeenCalledWith(goneFile, {
      source: 'sdk.on-demand-load',
      chunkError: true,
    });
    expect(await screen.findByText(NEW_VERSION)).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('offers it too when the browser names no file (WebKit), which may be gone', async () => {
    const webkit = new TypeError('Importing a module script failed.');

    await expect(offerReloadWhenGone(() => Promise.reject(webkit))).rejects.toBe(webkit);

    expect(fileCheck).not.toHaveBeenCalled();
    expect(await screen.findByText(NEW_VERSION)).toBeInTheDocument();
  });

  it('passes a failed request on with a report alone: the next call asks again', async () => {
    fileCheck.mockResolvedValueOnce(new Response(null, { status: 200 }));

    await expect(offerReloadWhenGone(() => Promise.reject(goneFile))).rejects.toBe(goneFile);
    await toastsSettled();

    expect(reportFrontendError).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(NEW_VERSION)).not.toBeInTheDocument();
  });

  it('asks nothing while offline, and nothing about an error that is no file of the app', async () => {
    vi.stubGlobal('navigator', { ...navigator, onLine: false });
    await expect(offerReloadWhenGone(() => Promise.reject(goneFile))).rejects.toBe(goneFile);
    vi.stubGlobal('navigator', { ...navigator, onLine: true });
    const refused = new Error('Request failed with status code 500');
    await expect(offerReloadWhenGone(() => Promise.reject(refused))).rejects.toBe(refused);
    await toastsSettled();

    expect(fileCheck).not.toHaveBeenCalled();
    expect(reportFrontendError).toHaveBeenCalledWith(refused, { source: 'sdk.on-demand-load', chunkError: false });
    expect(screen.queryByText(NEW_VERSION)).not.toBeInTheDocument();
  });

  it('answers with what the load gives', async () => {
    await expect(offerReloadWhenGone(() => Promise.resolve('client'))).resolves.toBe('client');
    expect(reportFrontendError).not.toHaveBeenCalled();
  });
});
