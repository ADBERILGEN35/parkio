import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, resetAuth, signInAs } from '@/test/utils';
import { ParkHereStartControl } from './ParkHereStartControl';

/**
 * The dialog's file, which stays for the tab once it is there: these tests run in this order, in a
 * file of their own.
 */
const file = vi.hoisted(() => ({ fails: true, answered: Promise.resolve() }));

vi.mock('./parkingOnDemand', async (importOriginal) => {
  const { ParkHerePinDialog } = await importOriginal<typeof import('./parkingOnDemand')>();
  return {
    ActiveParkingSessionDetails: () => null,
    get ParkHerePinDialog() {
      if (file.fails) throw new TypeError('Failed to fetch dynamically imported module: /assets/Pin.js');
      return ParkHerePinDialog;
    },
  };
});

vi.mock('@/app/onDemandFile', async (importOriginal) => {
  const { offerReloadWhenGone } = await importOriginal<typeof import('@/app/onDemandFile')>();
  return {
    offerReloadWhenGone: async (load: () => Promise<unknown>) => {
      await file.answered;
      return offerReloadWhenGone(load);
    },
  };
});

vi.mock('@/components/map/lazyMaps', () => ({ LazyMapPicker: () => <div>map</div> }));


beforeEach(() => {
  vi.spyOn(toast, 'showError').mockReset().mockImplementation(() => undefined);
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
  // The failed file is still on the server: a failed request, not a new release.
  server.use(http.head('*/assets/Pin.js', () => new HttpResponse(null)));
});

function renderControl() {
  const runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  renderWithProviders(<ParkHereStartControl />, { runtime });
  return { runtime, cta: screen.getByTestId('park-here-cta') };
}

/** The file is on its way until the test lets the server answer. */
function holdFile() {
  let answer!: () => void;
  file.answered = new Promise((resolve) => {
    answer = resolve;
  });
  return () => act(async () => answer());
}

it('says so when the dialog does not arrive, and can be pressed again', async () => {
  const { cta } = renderControl();
  await userEvent.setup().click(cta);

  await waitFor(() =>
    expect(toast.showError).toHaveBeenCalledWith(
      "Couldn't open the window for marking your car's place. Check your connection and press “I parked” again.",
    ),
  );
  expect(cta).toHaveAttribute('aria-disabled', 'false');
  expect(cta).toHaveFocus();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it('says nothing to a driver who signed out while the dialog loaded', async () => {
  const answer = holdFile();
  const { cta, runtime } = renderControl();
  await userEvent.setup().click(cta);
  expect(cta).toHaveAttribute('aria-busy', 'true');
  act(() => resetAuth(runtime));
  await answer();

  await waitFor(() => expect(cta).toHaveAttribute('aria-disabled', 'false'));
  expect(toast.showError).not.toHaveBeenCalled();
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
