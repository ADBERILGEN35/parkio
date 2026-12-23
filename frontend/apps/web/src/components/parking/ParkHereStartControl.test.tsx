import { API_ERROR_CATALOGUE, type ParkingSessionResponse } from '@parkio/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse, delay } from 'msw';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import type { MapPickerProps } from '@/components/map/MapPicker';
import { parkingKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
  withLocale,
} from '@/test/utils';
import { ParkHereStartControl } from './ParkHereStartControl';
// The control loads this file with the first question. Loaded with the tests, it is there when the first
// of them waits a second for the dialog; reading it took longer than that on a busy machine.
import './parkingOnDemand';

type PickerProps = MapPickerProps & { failedMessage?: string };

/** The map itself needs WebGL; pressing it is pressing this button. */
vi.mock('@/components/map/lazyMaps', () => ({
  LazyMapPicker: ({ latitude, longitude, onPick, fallbackCenter, failedMessage }: PickerProps) => (
    <button
      type="button"
      data-testid="picker"
      data-failed={failedMessage}
      data-pin={latitude === null ? 'none' : `${latitude},${longitude}`}
      data-center={fallbackCenter ? `${fallbackCenter.lat},${fallbackCenter.lng}` : 'default'}
      onClick={() => onPick(38.5, 27.2)}
    >
      map
    </button>
  ),
}));

let runtime: WebAppRuntime;

function renderControl() {
  return renderWithBaseProviders(<ParkHereStartControl />, { runtime });
}

function stubGeolocation(value: Partial<Geolocation> | undefined) {
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value });
}

const createdSession: ParkingSessionResponse = {
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  status: 'ACTIVE',
  parkingSource: 'MANUAL',
  startedAt: '2026-07-25T12:00:00.000Z',
  endedAt: null,
  latitude: 38.42,
  longitude: 27.14,
  estimatedFee: null,
  lastConfirmedAt: '2026-07-25T10:00:00.000Z',
  completionType: null,
};

beforeEach(() => {
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showInfo').mockImplementation(() => undefined);
  stubGeolocation({
    getCurrentPosition: (success) =>
      success({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition),
  });
});

describe('ParkHereStartControl', () => {
  it('starts a session, toasts success, and writes ACTIVE into the cache', async () => {
    let startCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async ({ request }) => {
        startCalls += 1;
        expect(request.headers.get('Idempotency-Key')).toBeTruthy();
        const body = (await request.json()) as { latitude: number; longitude: number };
        expect(body).toEqual({ latitude: 38.42, longitude: 27.14 });
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    const { queryClient } = renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalledWith('Parking location saved.');
    });
    expect(startCalls).toBe(1);
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toEqual(createdSession);
  });

  it('says "I parked" once in its compact form, on the button across its one row (WEBX-07, LK-35)', async () => {
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () => HttpResponse.json(createdSession, { status: 201 })),
    );
    const { unmount } = renderControl();
    const fullLead = screen.getByText('Save your current location as a parking session');
    expect(fullLead).not.toHaveClass('sr-only');
    // The full card puts its button below the title's row, across the card.
    expect(screen.getByTestId('park-here-start')).not.toHaveClass('flex');
    expect(screen.getByTestId('park-here-cta')).toHaveClass('w-full');
    unmount();

    renderWithBaseProviders(<ParkHereStartControl compact />, { runtime });
    const region = screen.getByRole('region', { name: 'Start parking session' });
    const lead = within(region).getByText('Save your current location as a parking session');
    const button = within(region).getByRole('button', { name: 'I parked: start a parking session with your current location' });
    expect(lead).toHaveClass('sr-only');
    // The region and the lead keep their words for screen readers; on screen the button says it alone.
    expect(within(region).getAllByText('I parked')).toEqual([button]);
    // One row: the car's picture and the button stand side by side.
    expect(region).toHaveClass('flex', 'items-center');
    expect(lead.closest('[data-testid="park-here-start"] > div')?.nextElementSibling).toBe(button);
    expect(button).toHaveClass('flex-1');

    await userEvent.setup().click(button);
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking location saved.'));
  });

  it('keeps its button, and the focus on it, when it changes form (WEBX-07)', () => {
    let setCompact: (compact: boolean) => void = () => undefined;
    function Harness() {
      const [compact, set] = useState(false);
      setCompact = set;
      return <ParkHereStartControl compact={compact} />;
    }
    renderWithBaseProviders(<Harness />, { runtime });
    const button = screen.getByTestId('park-here-cta');
    act(() => button.focus());

    act(() => setCompact(true));
    expect(screen.getByTestId('park-here-cta')).toBe(button);
    expect(button).toHaveFocus();

    act(() => setCompact(false));
    expect(screen.getByTestId('park-here-cta')).toBe(button);
    expect(button).toHaveFocus();
  });

  it('shows Locating then Saving while work is in flight', async () => {
    let resolveGeo: ((pos: GeolocationPosition) => void) | undefined;
    stubGeolocation({
      getCurrentPosition: (success) => {
        resolveGeo = success;
      },
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async () => {
        await delay(200);
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    expect(await screen.findByText('Locating…')).toBeInTheDocument();
    expect(screen.getByTestId('park-here-cta')).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('park-here-cta')).toHaveAttribute('aria-busy', 'true');

    resolveGeo?.({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition);

    expect(await screen.findByText('Saving…')).toBeInTheDocument();
    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalled();
    });
  });

  it('explains a refused location and lets the driver mark the car on the map instead (D-P18)', async () => {
    const bodies: unknown[] = [];
    stubGeolocation({
      getCurrentPosition: (_s, error) => error?.({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 } as GeolocationPositionError),
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );
    renderWithBaseProviders(<ParkHereStartControl />, { runtime, initialEntries: ['/map?lat=38.43&lng=27.15'] });
    const user = userEvent.setup();
    const cta = screen.getByTestId('park-here-cta');
    await user.click(cta);

    const dialog = await screen.findByRole('dialog', { name: 'Where is your car?' });
    expect(dialog).toHaveAccessibleDescription(/allow Location/);
    const picker = within(dialog).getByTestId('picker');
    // The map opens where the driver was looking, and nothing is marked for them.
    expect(picker).toHaveAttribute('data-center', '38.43,27.15');
    expect(picker).toHaveAttribute('data-pin', 'none');
    // Without a map the search is what is left: this dialog has no coordinate fields.
    expect(picker).toHaveAttribute('data-failed', "The map could not load. You can search for your car's place above.");
    const save = within(dialog).getByRole('button', { name: 'Save this place' });
    expect(save).toBeDisabled();
    // A place can also be searched for, so the keyboard is enough.
    expect(within(dialog).getByRole('combobox')).toBeInTheDocument();

    await user.click(picker);
    expect(within(dialog).getByRole('status')).toHaveTextContent("Your car's place is marked.");
    await user.click(save);

    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking location saved.'));
    expect(bodies).toEqual([{ latitude: 38.5, longitude: 27.2 }]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the refused-location dialog on Escape, without saving, and gives the focus back', async () => {
    let refuse: PositionErrorCallback | null | undefined;
    let asked = 0;
    stubGeolocation({
      getCurrentPosition: (_s, error) => {
        asked += 1;
        refuse = error;
      },
    });
    renderControl();
    const user = userEvent.setup();
    const cta = screen.getByTestId('park-here-cta');
    await user.click(cta);
    // While the browser asks: still focusable, as a focused button that becomes disabled drops the keyboard.
    await waitFor(() => expect(cta).toHaveAttribute('aria-disabled', 'true'));
    expect(cta).toBeEnabled();
    expect(cta).toHaveFocus();
    await user.click(cta);
    expect(asked).toBe(1);
    act(() => refuse?.({ code: 1, PERMISSION_DENIED: 1, TIMEOUT: 3 } as GeolocationPositionError));

    const dialog = await screen.findByRole('dialog', { name: 'Where is your car?' });
    await waitFor(() => expect(dialog).toContainElement(document.activeElement as HTMLElement));
    await user.keyboard('{Escape}');

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(cta).toHaveFocus();
  });

  it('asks before it saves a location found only roughly, and saves it as it is when told so (WMAP-24)', async () => {
    const bodies: unknown[] = [];
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords: { latitude: 38.42, longitude: 27.14, accuracy: 1800 } } as GeolocationPosition),
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );
    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    const dialog = await screen.findByRole('dialog', { name: 'Where is your car?' });
    expect(dialog).toHaveAccessibleDescription(/accurate to about 1\.8 km/);
    expect(bodies).toEqual([]);
    expect(within(dialog).getByTestId('picker')).toHaveAttribute('data-pin', '38.42,27.14');

    await user.click(within(dialog).getByRole('button', { name: 'Save this place' }));
    await waitFor(() => expect(bodies).toEqual([{ latitude: 38.42, longitude: 27.14 }]));
  });

  it('saves a location found within 100 m at once', async () => {
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords: { latitude: 38.42, longitude: 27.14, accuracy: 100 } } as GeolocationPosition),
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () => HttpResponse.json(createdSession, { status: 201 })),
    );
    renderControl();
    await userEvent.setup().click(screen.getByTestId('park-here-cta'));

    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking location saved.'));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('keeps the marked place when saving fails, so that it can be saved again', async () => {
    let attempts = 0;
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    stubGeolocation(undefined);
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async () => {
        attempts += 1;
        await answered;
        return attempts === 1
          ? HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 })
          : HttpResponse.json(createdSession, { status: 201 });
      }),
    );
    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));
    const dialog = await screen.findByRole('dialog', { name: 'Where is your car?' });
    await user.click(within(dialog).getByTestId('picker'));
    const save = within(dialog).getByRole('button', { name: 'Save this place' });
    await user.click(save);
    // Focusable while it saves, and a second press sends nothing.
    await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'));
    expect(save).toBeEnabled();
    await user.click(save);
    answer();

    await waitFor(() => expect(toast.showError).toHaveBeenCalledWith("Couldn't start your parking session. Try again."));
    expect(attempts).toBe(1);
    expect(save).toHaveFocus();
    expect(within(dialog).getByTestId('picker')).toHaveAttribute('data-pin', '38.5,27.2');
    await user.click(within(dialog).getByRole('button', { name: 'Save this place' }));
    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalledWith('Parking location saved.'));
  });

  it('does not call start when the permission is denied', async () => {
    let startCalls = 0;
    stubGeolocation({
      getCurrentPosition: (_s, error) => {
        error?.({
          code: 1,
          PERMISSION_DENIED: 1,
          POSITION_UNAVAILABLE: 2,
          TIMEOUT: 3,
          message: 'denied',
        } as GeolocationPositionError);
      },
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () => {
        startCalls += 1;
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    expect(await screen.findByText(/Location is blocked for Parkio/)).toBeInTheDocument();
    expect(startCalls).toBe(0);
  });

  it('says that the browser has no location and does not call start', async () => {
    let startCalls = 0;
    stubGeolocation(undefined);
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () => {
        startCalls += 1;
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    expect(await screen.findByText(/Location is not supported in this browser\./)).toBeInTheDocument();
    expect(startCalls).toBe(0);
  });

  it('rejects invalid coordinates without calling start', async () => {
    let startCalls = 0;
    stubGeolocation({
      getCurrentPosition: (success) =>
        success({ coords: { latitude: Number.NaN, longitude: 27.14 } } as GeolocationPosition),
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () => {
        startCalls += 1;
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    await waitFor(() => {
      expect(toast.showError).toHaveBeenCalledWith("Couldn't use that location. Try again.");
    });
    expect(startCalls).toBe(0);
  });

  it('prevents duplicate mutations while busy', async () => {
    let startCalls = 0;
    let resolveGeo: ((pos: GeolocationPosition) => void) | undefined;
    stubGeolocation({
      getCurrentPosition: (success) => {
        resolveGeo = success;
      },
    });
    server.use(
      http.post(`${API_BASE}/parking/sessions`, async () => {
        startCalls += 1;
        await delay(100);
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    renderControl();
    const user = userEvent.setup();
    const cta = screen.getByTestId('park-here-cta');
    await user.click(cta);
    await user.click(cta);
    await user.click(cta);

    resolveGeo?.({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition);

    await waitFor(() => {
      expect(toast.showSuccess).toHaveBeenCalled();
    });
    expect(startCalls).toBe(1);
  });

  it('reconciles ACTIVE on 409 and shows a friendly info toast', async () => {
    let activeGets = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () =>
        HttpResponse.json(
          apiErrorBody('ACTIVE_PARKING_SESSION_EXISTS', 'Active session exists'),
          { status: 409 },
        ),
      ),
      http.get(`${API_BASE}/parking/sessions/active`, () => {
        activeGets += 1;
        return HttpResponse.json(createdSession);
      }),
    );

    const { queryClient } = renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    await waitFor(() => {
      expect(toast.showInfo).toHaveBeenCalledWith(
        'You already have an active parking session.',
      );
    });
    expect(toast.showError).not.toHaveBeenCalled();
    expect(activeGets).toBeGreaterThanOrEqual(1);
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toEqual(createdSession);
  });

  it('ignores geolocation that resolves after logout', async () => {
    let resolveGeo: ((pos: GeolocationPosition) => void) | undefined;
    stubGeolocation({
      getCurrentPosition: (success) => {
        resolveGeo = success;
      },
    });
    let startCalls = 0;
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () => {
        startCalls += 1;
        return HttpResponse.json(createdSession, { status: 201 });
      }),
    );

    const { queryClient } = renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));
    expect(screen.getByTestId('park-here-cta')).toHaveAttribute('aria-disabled', 'true');

    runtime.authStore.getState().clearSession();
    resolveGeo?.({ coords: { latitude: 38.42, longitude: 27.14 } } as GeolocationPosition);

    await waitFor(() => {
      expect(screen.getByTestId('park-here-cta')).toHaveAttribute('aria-disabled', 'false');
    });
    expect(startCalls).toBe(0);
    expect(queryClient.getQueryData(parkingKeys.activeSession())).toBeUndefined();
    expect(toast.showSuccess).not.toHaveBeenCalled();
  });

  // #674: the gateway answers a rate-limited call with RATE_LIMITED and English text, on every route
  // (RateLimitedResponseGlobalFilter, #733). The toast takes the shared catalogue's message.
  it('toasts a rate-limited start from the error catalogue, never the backend text', async () => {
    await withLocale('tr');
    server.use(
      http.post(`${API_BASE}/parking/sessions`, () =>
        HttpResponse.json(apiErrorBody('RATE_LIMITED', 'Too many requests. Try again later.'), {
          status: 429,
        }),
      ),
    );

    renderControl();
    const user = userEvent.setup();
    await user.click(screen.getByTestId('park-here-cta'));

    await waitFor(() => {
      expect(toast.showError).toHaveBeenCalledWith(API_ERROR_CATALOGUE.RATE_LIMITED.tr);
    });
    expect(toast.showError).not.toHaveBeenCalledWith('Too many requests. Try again later.');
  });
});
