import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The appeal's file: its own address always fails; `served` says whether a new address brings it. */
const file = vi.hoisted(() => ({ served: false, addresses: [] as string[] }));
vi.mock('@/features/appeals/SuspendedAppeal', () => {
  throw new TypeError('Failed to fetch dynamically imported module: http://app.test/assets/SuspendedAppeal.js');
});
vi.mock('@/lib/chunkReload', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/chunkReload')>();
  return {
    ...original,
    // Vitest keeps the browser's error as the cause of its own.
    isChunkLoadError: (error: unknown) =>
      original.isChunkLoadError(error instanceof Error && error.cause ? error.cause : error),
  };
});
vi.mock('@/lib/importAgain', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    ...original,
    importNamed: (load: () => Promise<Record<string, unknown>>, name: string) =>
      original.importNamed(load, name, async (address) => {
        file.addresses.push(address);
        if (!file.served) throw new TypeError(`Failed to fetch dynamically imported module: ${address}`);
        return { SuspendedAppeal: () => <p>Appeal form</p> };
      }),
  };
});

const originalLocation = window.location;
let reload: ReturnType<typeof vi.fn>;
let page: typeof import('./AccountSuspendedPage');
let utils: typeof import('@/test/utils');

beforeEach(async () => {
  // The page keeps what became of the file, so each test loads the page anew.
  vi.resetModules();
  page = await import('./AccountSuspendedPage');
  utils = await import('@/test/utils');
  file.addresses = [];
  reload = vi.fn();
  Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, reload } });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  vi.restoreAllMocks();
});

function openPage() {
  const runtime = utils.createTestAppRuntime(undefined, ['/'], { bootstrapPending: true });
  runtime.authStore.getState().markAccountRestricted('ACCOUNT_NOT_ACTIVE');
  utils.renderWithProviders(<page.AccountSuspendedPage />, { runtime });
}

describe('AccountSuspendedPage without the file of the appeal', () => {
  it('asks for the file again by itself', async () => {
    file.served = true;
    openPage();
    expect(await screen.findByText('Appeal form')).toBeInTheDocument();
    expect(file.addresses).toEqual([expect.stringMatching(/\/SuspendedAppeal\.js\?again=\d+$/)]);
  });

  it('offers the reload when the file cannot be fetched, and keeps the rest of the page', async () => {
    file.served = false;
    openPage();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The appeal could not be loaded. Check your connection and reload the page.',
    );
    expect(screen.getByRole('link', { name: 'info@parkio.dev' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(reload).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Reload' }));
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
