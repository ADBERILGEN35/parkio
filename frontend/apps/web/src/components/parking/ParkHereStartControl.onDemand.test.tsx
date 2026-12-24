import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, resetAuth, signInAs } from '@/test/utils';
import { ParkHereStartControl } from './ParkHereStartControl';

/**
 * The dialog's file, which stays for the tab once it is there: these tests run in this order, in a
 * file of their own.
 */
const file = vi.hoisted(() => ({ fails: true, asked: 0, answered: Promise.resolve() }));

vi.mock('./parkingOnDemand', async (importOriginal) => {
  const { ParkHerePinDialog } = await importOriginal<typeof import('./parkingOnDemand')>();
  return {
    ActiveParkingSessionDetails: () => null,
    PlaceJustLeft: () => null,
    get ParkHerePinDialog() {
      file.asked += 1;
      if (file.fails) throw new TypeError('Failed to fetch dynamically imported module: /assets/Pin.js');
      return ParkHerePinDialog;
    },
  };
});

vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importAgain } = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    importAgain: async (load: () => Promise<unknown>) => {
      await file.answered;
      // The request under a new address fails at once too.
      return importAgain(load, () => Promise.reject(new Error('not there')));
    },
  };
});

vi.mock('@/components/map/lazyMaps', () => ({ LazyMapPicker: () => <div>map</div> }));

// The first import of the real dialog takes a while on a busy machine; the tests do not wait for it.
beforeAll(async () => {
  await import('./parkingOnDemand');
}, 60_000);

beforeEach(() => {
  file.asked = 0;
  vi.spyOn(toast, 'showError').mockReset().mockImplementation(() => undefined);
  vi.spyOn(toast, 'showErrorWithReload').mockReset().mockImplementation(() => undefined);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
  // The failed file is still on the server: a failed request, not a new release.
  server.use(http.head('*/assets/Pin.js', () => new HttpResponse(null)));
});

function renderControl() {
  const runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  const { unmount } = renderWithProviders(<ParkHereStartControl />, { runtime });
  return { runtime, unmount, cta: screen.getByTestId('park-here-cta') };
}

/** The file is on its way until the test lets the server answer. */
function holdFile() {
  let answer!: () => void;
  file.answered = new Promise((resolve) => {
    answer = resolve;
  });
  return () => act(async () => answer());
}

const NOT_ARRIVED =
  "Couldn't open the window for marking your car's place. Check your connection and press “I parked” again.";

/** Long enough for the check of a failed file, which the test server answers at once. */
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

it('asks for the dialog at the press, while the location is still being found', async () => {
  const getCurrentPosition = vi.fn();
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition } });
  const { cta } = renderControl();
  expect(file.asked).toBe(0);
  await userEvent.setup().click(cta);

  await waitFor(() => expect(file.asked).toBe(1));
  expect(getCurrentPosition).toHaveBeenCalledOnce();
  expect(cta).toHaveTextContent('Locating…');
});

it('says so when the dialog does not arrive, can be pressed again, and then offers the reload', async () => {
  const { cta } = renderControl();
  const user = userEvent.setup();
  await user.click(cta);

  await waitFor(() => expect(toast.showError).toHaveBeenCalledWith(NOT_ARRIVED));
  expect(cta).toHaveAttribute('aria-disabled', 'false');
  expect(cta).toHaveFocus();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await settle();
  expect(toast.showErrorWithReload).not.toHaveBeenCalled();

  await user.click(cta);
  await waitFor(() =>
    expect(toast.showErrorWithReload).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Part of Parkio could not be loaded/),
      'Reload',
    ),
  );
  expect(toast.showError).toHaveBeenCalledTimes(2);
});

it('names a new version, and nothing else, when a release replaced the dialog', async () => {
  server.use(http.head('*/assets/Pin.js', () => new HttpResponse(null, { status: 404 })));
  const { cta } = renderControl();
  const user = userEvent.setup();
  for (const press of [1, 2]) {
    await user.click(cta);
    await waitFor(() => expect(toast.showErrorWithReload).toHaveBeenCalledTimes(press));
    await waitFor(() => expect(cta).toHaveAttribute('aria-disabled', 'false'));
    await settle();
  }

  // Pressing again cannot bring that file back.
  expect(toast.showError).not.toHaveBeenCalled();
  expect(toast.showErrorWithReload).toHaveBeenCalledTimes(2);
  for (const [message] of vi.mocked(toast.showErrorWithReload).mock.calls) {
    expect(message).toMatch(/^A new version of Parkio is available/);
  }
});

it.each([
  ['only a second question to the server would find the file gone', [503, 404], true],
  ['there is no connection', [404, 404], false],
])('says that the dialog did not open, and nothing else, when %s', async (_case, statuses, online) => {
  const answers = [...statuses];
  server.use(http.head('*/assets/Pin.js', () => new HttpResponse(null, { status: answers.shift() ?? 200 })));
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(online);
  const { cta } = renderControl();
  await userEvent.setup().click(cta);

  await waitFor(() => expect(toast.showError).toHaveBeenCalledExactlyOnceWith(NOT_ARRIVED));
  await settle();
  expect(toast.showErrorWithReload).not.toHaveBeenCalled();
});

it('stays busy until the server has said whether the dialog is gone, and says nothing after a sign-out', async () => {
  let answer!: () => void;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const checked = vi.fn();
  server.use(
    http.head('*/assets/Pin.js', async () => {
      checked();
      await answered;
      return new HttpResponse(null);
    }),
  );
  const { cta, runtime } = renderControl();
  await userEvent.setup().click(cta);
  await waitFor(() => expect(checked).toHaveBeenCalled());
  await settle();
  expect(cta).toHaveAttribute('aria-disabled', 'true');
  expect(toast.showError).not.toHaveBeenCalled();

  act(() => resetAuth(runtime));
  answer();
  await waitFor(() => expect(cta).toHaveAttribute('aria-disabled', 'false'));
  await settle();
  expect(toast.showError).not.toHaveBeenCalled();
});

it.each([
  { next: 'nobody', signInNext: false },
  { next: 'another account', signInNext: true },
])('says nothing to a driver who signed out while the dialog loaded, with $next signed in by then', async ({ signInNext }) => {
  const { cta, runtime } = renderControl();
  const user = userEvent.setup();
  await user.click(cta);
  await waitFor(() => expect(toast.showError).toHaveBeenCalledOnce());

  const answer = holdFile();
  await user.click(cta);
  expect(cta).toHaveAttribute('aria-busy', 'true');
  act(() => {
    resetAuth(runtime);
    if (!signInNext) return;
    runtime.authStore.getState().setSession('other-access-token', {
      id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
      email: 'other@parkio.dev',
      status: 'ACTIVE',
      roles: ['USER'],
    });
  });
  await answer();

  await waitFor(() => expect(cta).toHaveAttribute('aria-disabled', 'false'));
  await settle();
  expect(toast.showError).toHaveBeenCalledOnce();
  expect(toast.showErrorWithReload).not.toHaveBeenCalled();
});

it('says nothing on another page', async () => {
  const answer = holdFile();
  const { cta, unmount } = renderControl();
  await userEvent.setup().click(cta);
  expect(cta).toHaveAttribute('aria-busy', 'true');
  unmount();
  await answer();
  await settle();

  expect(toast.showError).not.toHaveBeenCalled();
});

it('stops waiting for a dialog that takes too long, and then offers the reload', async () => {
  const answer = holdFile();
  const { cta } = renderControl();
  vi.useFakeTimers();
  try {
    fireEvent.click(cta);
    await act(() => vi.advanceTimersByTimeAsync(9_000));
    // The location is not being looked for any more.
    expect(cta).toHaveTextContent('Loading…');
    expect(toast.showError).not.toHaveBeenCalled();

    await act(() => vi.advanceTimersByTimeAsync(1_000));
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(NOT_ARRIVED);
    expect(toast.showErrorWithReload).not.toHaveBeenCalled();
    expect(cta).toHaveAttribute('aria-disabled', 'false');

    // The next press waits for the same request, which may never be answered.
    fireEvent.click(cta);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(toast.showErrorWithReload).toHaveBeenCalledExactlyOnceWith(
      expect.stringMatching(/^Part of Parkio could not be loaded/),
      'Reload',
    );
  } finally {
    vi.useRealTimers();
  }
  // The next test starts without a request under way.
  await answer();
  await settle();
});

it('stays busy until the dialog is there, which then takes the focus and gives it back', async () => {
  file.fails = false;
  const answer = holdFile();
  const { cta } = renderControl();
  const user = userEvent.setup();
  await user.click(cta);
  expect(cta).toHaveAttribute('aria-disabled', 'true');
  expect(cta).toHaveAttribute('aria-busy', 'true');
  expect(cta).toHaveFocus();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

  await answer();
  const dialog = await screen.findByRole('dialog', { name: 'Where is your car?' });
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Where is your car?' })).toHaveFocus());
  expect(dialog).toHaveAccessibleDescription(/not supported in this browser/);
  expect(cta).toHaveAttribute('aria-disabled', 'false');
  await user.keyboard('{Escape}');
  expect(cta).toHaveFocus();
});
