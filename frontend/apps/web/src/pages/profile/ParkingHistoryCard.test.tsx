import type { ParkingSessionResponse } from '@parkio/types';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import * as openMaps from '@/components/parking/openParkingMaps';
import * as shareLoc from '@/components/parking/shareParkingLocation';
import { parkingKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
} from '@/test/utils';
import { ParkingHistoryCard } from './ParkingHistoryCard';

let runtime: WebAppRuntime;

function session(
  overrides: Partial<ParkingSessionResponse> & Pick<ParkingSessionResponse, 'id' | 'status'>,
): ParkingSessionResponse {
  return {
    parkingSource: 'MANUAL',
    startedAt: '2026-07-25T10:00:00.000Z',
    endedAt: '2026-07-25T11:30:00.000Z',
    latitude: 38.42,
    longitude: 27.14,
    estimatedFee: null,
  lastConfirmedAt: '2026-07-25T10:00:00.000Z',
  completionType: overrides.status === 'ACTIVE' ? null : 'MANUAL',
    ...overrides,
  };
}

const completed = session({
  id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  status: 'COMPLETED',
  parkingSource: 'MANUAL',
});

const cancelled = session({
  id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  status: 'CANCELLED',
  parkingSource: 'COMMUNITY',
  startedAt: '2026-07-24T09:00:00.000Z',
  endedAt: '2026-07-24T09:45:00.000Z',
});

function historyUrl() {
  return `${API_BASE}/parking/sessions/history`;
}

function renderHistory(initialEntries = ['/profile']) {
  return renderWithBaseProviders(
    <Routes>
      <Route path="/profile" element={<ParkingHistoryCard />} />
      <Route path="/map" element={<div>Map page</div>} />
    </Routes>,
    { runtime, initialEntries },
  );
}

beforeEach(() => {
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showInfo').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('ParkingHistoryCard', () => {
  it('renders empty state and links to the map', async () => {
    server.use(
      http.get(historyUrl(), () => HttpResponse.json({ items: [], nextCursor: null })),
    );
    renderHistory();

    expect(await screen.findByText('No parking history yet')).toBeInTheDocument();
    expect(screen.queryByTestId('parking-history-delete-all')).not.toBeInTheDocument();
    expect(screen.getByTestId('parking-history-go-map')).toHaveAttribute('href', '/map');
  });

  it('shows initial error with retry that recovers', async () => {
    let attempts = 0;
    server.use(
      http.get(historyUrl(), () => {
        attempts += 1;
        if (attempts === 1) {
          return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 });
        }
        return HttpResponse.json({ items: [completed], nextCursor: null });
      }),
    );
    renderHistory();
    const user = userEvent.setup();

    expect(await screen.findByTestId('parking-history-error')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /Try again/i }));
    expect(await screen.findByTestId('parking-history-list')).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('renders completed and cancelled rows with sources and no ids/coords', async () => {
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed, cancelled], nextCursor: null }),
      ),
    );
    renderHistory();

    const list = await screen.findByTestId('parking-history-list');
    expect(within(list).getByText('Completed')).toBeInTheDocument();
    expect(within(list).getByText('Cancelled')).toBeInTheDocument();
    expect(within(list).getByText('Saved manually')).toBeInTheDocument();
    expect(within(list).getByText('Community parking spot')).toBeInTheDocument();
    expect(within(list).getByText('You ended parking')).toBeInTheDocument();
    expect(screen.queryByText(completed.id)).not.toBeInTheDocument();
    expect(screen.queryByText(/38\.42/)).not.toBeInTheDocument();
    expect(screen.queryByText(/27\.14/)).not.toBeInTheDocument();
  });

  it('shows an auto-completed badge for scheduler completions', async () => {
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({
          items: [{ ...completed, completionType: 'AUTO' }],
          nextCursor: null,
        }),
      ),
    );
    renderHistory();

    expect(await screen.findByTestId('parking-history-completion-type')).toHaveTextContent(
      'Automatically ended',
    );
  });

  it('renders facility and auto sources without crashing', async () => {
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({
          items: [
            { ...completed, parkingSource: 'FACILITY' },
            {
              ...cancelled,
              parkingSource: 'AUTO',
            },
          ],
          nextCursor: null,
        }),
      ),
    );
    renderHistory();
    expect(await screen.findByText('Facility parking')).toBeInTheDocument();
    expect(screen.getByText('Automatically saved')).toBeInTheDocument();
  });

  it('hides ACTIVE payloads from the history list', async () => {
    const active = session({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      status: 'ACTIVE',
      endedAt: null,
    });
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [active, completed], nextCursor: null }),
      ),
    );
    renderHistory();
    await screen.findByTestId('parking-history-list');
    expect(screen.getAllByTestId('parking-history-row')).toHaveLength(1);
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.queryByText('Active')).not.toBeInTheDocument();
  });

  it('appends next page without duplicating rows and blocks double load-more', async () => {
    let page2Hits = 0;
    server.use(
      http.get(historyUrl(), ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (!cursor) {
          return HttpResponse.json({ items: [completed], nextCursor: 'cursor-2' });
        }
        page2Hits += 1;
        return HttpResponse.json({ items: [cancelled, completed], nextCursor: null });
      }),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    const loadMore = await screen.findByTestId('parking-history-load-more');
    await user.dblClick(loadMore);

    await waitFor(() => expect(screen.getByText('Cancelled')).toBeInTheDocument());
    expect(screen.getAllByTestId('parking-history-row')).toHaveLength(2);
    expect(page2Hits).toBe(1);
  });

  it('goes on from the first new record when the last page takes the button away', async () => {
    const older = session({
      id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
      status: 'COMPLETED',
      startedAt: '2026-07-23T09:00:00.000Z',
    });
    server.use(
      http.get(historyUrl(), ({ request }) =>
        HttpResponse.json(
          new URL(request.url).searchParams.has('cursor')
            ? { items: [cancelled, older], nextCursor: null }
            : { items: [completed], nextCursor: 'cursor-2' },
        ),
      ),
    );
    renderHistory();
    const user = userEvent.setup();

    const loadMore = await screen.findByTestId('parking-history-load-more');
    loadMore.focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(screen.getAllByTestId('parking-history-row')).toHaveLength(3));
    expect(loadMore).not.toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toHaveAttribute('data-history-session-id', cancelled.id));
  });

  it('preserves loaded rows when the next page fails', async () => {
    server.use(
      http.get(historyUrl(), ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor');
        if (!cursor) {
          return HttpResponse.json({ items: [completed], nextCursor: 'cursor-2' });
        }
        return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'page2'), { status: 500 });
      }),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-load-more'));
    expect(await screen.findByText(/Couldn't load more history/i)).toBeInTheDocument();
    expect(screen.getByText('Completed')).toBeInTheDocument();
    expect(screen.getByTestId('parking-history-list')).toBeInTheDocument();
  });

  it('opens maps and shares through PR4 helpers', async () => {
    const mapsSpy = vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(true);
    const shareSpy = vi.spyOn(shareLoc, 'shareParkingLocation').mockResolvedValue({
      ok: true,
      method: 'share',
    });
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed], nextCursor: null }),
      ),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-open-maps'));
    expect(mapsSpy).toHaveBeenCalledWith(38.42, 27.14);

    await user.click(screen.getByTestId('parking-history-share'));
    expect(shareSpy).toHaveBeenCalled();
    const shareArg = shareSpy.mock.calls[0]![0];
    expect(JSON.stringify(shareArg)).not.toContain(completed.id);
  });

  it('shows the map link to copy by hand when it can neither share nor copy (#811)', async () => {
    const copyByHand = vi.spyOn(toast, 'showErrorWithCopyableText').mockImplementation(() => undefined);
    vi.spyOn(shareLoc, 'shareParkingLocation').mockResolvedValue({
      ok: false,
      reason: 'unavailable',
      url: 'https://www.openstreetmap.org/?mlat=38.42&mlon=27.14#map=18/38.42/27.14',
    });
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed], nextCursor: null }),
      ),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-share'));
    await waitFor(() => {
      expect(copyByHand).toHaveBeenCalledWith(
        "Couldn't share or copy the parked location. Copy this map link yourself:",
        'https://www.openstreetmap.org/?mlat=38.42&mlon=27.14#map=18/38.42/27.14',
      );
    });
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it('disables open/share for invalid coordinates', async () => {
    const coords = await import('@/components/map/parkedCarCoords');
    vi.spyOn(coords, 'isUsableParkedCoordinate').mockReturnValue(false);
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed], nextCursor: null }),
      ),
    );
    renderHistory();
    await screen.findByText('Completed');
    expect(screen.getByTestId('parking-history-open-maps')).toBeDisabled();
    expect(screen.getByTestId('parking-history-share')).toBeDisabled();
  });

  it('requires confirmation for single delete and can keep the record', async () => {
    const deleteSpy = vi.fn();
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed], nextCursor: null }),
      ),
      http.delete(`${API_BASE}/parking/sessions/${completed.id}`, () => {
        deleteSpy();
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-delete'));
    expect(screen.getByTestId('parking-history-delete-confirm')).toBeInTheDocument();
    await user.click(screen.getByTestId('parking-history-keep-record'));
    expect(screen.queryByTestId('parking-history-delete-confirm')).not.toBeInTheDocument();
    expect(deleteSpy).not.toHaveBeenCalled();
  });

  it('deletes one row after confirm and reconciles the list', async () => {
    let deleted = false;
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({
          items: deleted ? [cancelled] : [completed, cancelled],
          nextCursor: null,
        }),
      ),
      http.delete(`${API_BASE}/parking/sessions/${completed.id}`, async () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    const completedRow = screen
      .getByText('Completed')
      .closest<HTMLElement>('[data-testid="parking-history-row"]')!;
    await user.click(within(completedRow).getByTestId('parking-history-delete'));
    await user.click(screen.getByTestId('parking-history-confirm-delete'));

    await waitFor(() => expect(toast.showSuccess).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByText('Completed')).not.toBeInTheDocument());
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    await waitFor(() => {
      const focused = document.activeElement as HTMLElement | null;
      expect(focused?.getAttribute('data-history-session-id')).toBe(cancelled.id);
    });
  });

  it('takes the row away at once, while the list is still being read again', async () => {
    let deleted = false;
    server.use(
      http.get(historyUrl(), async () => {
        if (deleted) await delay('infinite');
        return HttpResponse.json({ items: [completed, cancelled], nextCursor: null });
      }),
      http.delete(`${API_BASE}/parking/sessions/${completed.id}`, () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderHistory();
    const user = userEvent.setup();

    const row = (await screen.findByText('Completed')).closest<HTMLElement>('[data-testid="parking-history-row"]')!;
    await user.click(within(row).getByTestId('parking-history-delete'));
    await user.click(screen.getByTestId('parking-history-confirm-delete'));

    await waitFor(() => expect(screen.queryByText('Completed')).not.toBeInTheDocument());
    expect(toast.showSuccess).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    // The other row is usable again: nothing waits for the second read.
    expect(screen.getByTestId('parking-history-delete')).toBeEnabled();
  });

  it.each([
    {
      what: 'one record',
      trigger: 'parking-history-delete',
      question: 'Remove this parking record from your history? This cannot be undone.',
      keep: 'parking-history-keep-record',
      confirm: 'parking-history-confirm-delete',
    },
    {
      what: 'all records',
      trigger: 'parking-history-delete-all',
      question:
        'Delete all completed and cancelled parking history? Your active parking session is not affected.',
      keep: 'parking-history-keep-all',
      confirm: 'parking-history-confirm-delete-all',
    },
  ])('keeps the keyboard with the question about $what, also when it fails (WM-19)', async (row) => {
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const failure = async () => {
      await held;
      return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'nope'), { status: 500 });
    };
    server.use(
      http.get(historyUrl(), () => HttpResponse.json({ items: [completed], nextCursor: null })),
      http.delete(`${API_BASE}/parking/sessions/${completed.id}`, failure),
      http.delete(`${API_BASE}/parking/sessions/history`, failure),
    );
    renderHistory();
    const user = userEvent.setup();
    await screen.findByText('Completed');

    const ask = async () => {
      screen.getByTestId(row.trigger).focus();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('dialog', { name: row.question })).toBeInTheDocument();
      await waitFor(() => expect(screen.getByTestId(row.keep)).toHaveFocus());
    };

    await ask();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByTestId(row.trigger)).toHaveFocus());

    await ask();
    await user.click(screen.getByTestId(row.confirm));
    // Too late to take it back: the question stays until the answer is there.
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    answer();
    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByTestId(row.trigger)).toHaveFocus());
  });

  it('preserves the row when single delete fails', async () => {
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed], nextCursor: null }),
      ),
      http.delete(`${API_BASE}/parking/sessions/${completed.id}`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'nope'), { status: 500 }),
      ),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-delete'));
    await user.click(screen.getByTestId('parking-history-confirm-delete'));

    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
    expect(screen.getByText('Completed')).toBeInTheDocument();
  });

  it('requires confirmation for delete-all and does not clear active-session cache', async () => {
    const active = session({
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      status: 'ACTIVE',
      endedAt: null,
    });
    let wiped = false;
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({
          items: wiped ? [] : [completed],
          nextCursor: null,
        }),
      ),
      http.delete(`${API_BASE}/parking/sessions/history`, async () => {
        wiped = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );

    const view = renderHistory();
    view.queryClient.setQueryData(parkingKeys.activeSession(), active);

    const user = userEvent.setup();
    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-delete-all'));
    expect(screen.getByTestId('parking-history-delete-all-confirm')).toBeInTheDocument();
    await user.click(screen.getByTestId('parking-history-confirm-delete-all'));

    await waitFor(() =>
      expect(screen.getByText('No parking history yet')).toBeInTheDocument(),
    );
    expect(view.queryClient.getQueryData(parkingKeys.activeSession())).toEqual(active);
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByTestId('parking-history-empty-focus'),
      );
    });
  });

  it('keeps the keyboard at the question about deleting everything, and at its button afterwards', async () => {
    server.use(http.get(historyUrl(), () => HttpResponse.json({ items: [completed], nextCursor: null })));
    renderHistory();
    const user = userEvent.setup();

    await user.click(await screen.findByTestId('parking-history-delete-all'));
    const question = screen.getByRole('dialog', { name: /^Delete all completed and cancelled parking history\?/ });
    await waitFor(() => expect(within(question).getByRole('button', { name: 'Keep records' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Keep records' }));
    expect(screen.getByTestId('parking-history-delete-all')).toHaveFocus();
  });

  it.each([
    ['works', 204],
    ['fails', 500],
  ])('leaves the keyboard where the user has moved it before delete-all %s', async (_how, status) => {
    let answer!: () => void;
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    let wiped = false;
    server.use(
      http.get(historyUrl(), () => HttpResponse.json({ items: wiped ? [] : [completed], nextCursor: null })),
      http.delete(`${API_BASE}/parking/sessions/history`, async () => {
        await answered;
        wiped = status === 204;
        return wiped
          ? new HttpResponse(null, { status })
          : HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'nope'), { status });
      }),
    );
    renderHistory();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId('parking-history-delete-all'));
    await user.click(screen.getByTestId('parking-history-confirm-delete-all'));
    const elsewhere = document.body.appendChild(document.createElement('button'));
    onTestFinished(() => elsewhere.remove());
    elsewhere.focus();
    answer();

    expect(
      await screen.findByTestId(status === 204 ? 'parking-history-empty-focus' : 'parking-history-delete-all'),
    ).toBeInTheDocument();
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(elsewhere).toHaveFocus();
  });

  // The answer comes before React renders the empty list. That mostly takes less than a frame, but a frame that
  // was just about to come finds no empty list yet.
  it.each([
    ['the last record', 'parking-history-delete', 'parking-history-confirm-delete', completed.id],
    ['all records', 'parking-history-delete-all', 'parking-history-confirm-delete-all', 'history'],
  ])('gives the keyboard to the empty list after deleting %s, also when a frame comes early', async (_what, trigger, confirm, path) => {
    let deleted = false;
    server.use(
      http.get(historyUrl(), () => HttpResponse.json({ items: deleted ? [] : [completed], nextCursor: null })),
      http.delete(`${API_BASE}/parking/sessions/${path}`, () => {
        deleted = true;
        vi.spyOn(window, 'requestAnimationFrame').mockImplementationOnce((callback) => {
          queueMicrotask(() => callback(performance.now()));
          return 0;
        });
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderHistory();
    const user = userEvent.setup();
    await user.click(await screen.findByTestId(trigger));
    await user.click(screen.getByTestId(confirm));

    await waitFor(() => expect(screen.getByTestId('parking-history-empty-focus')).toHaveFocus());
  });

  it('keeps the list when delete-all fails', async () => {
    server.use(
      http.get(historyUrl(), () =>
        HttpResponse.json({ items: [completed], nextCursor: null }),
      ),
      http.delete(`${API_BASE}/parking/sessions/history`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'nope'), { status: 500 }),
      ),
    );
    renderHistory();
    const user = userEvent.setup();

    await screen.findByText('Completed');
    await user.click(screen.getByTestId('parking-history-delete-all'));
    await user.click(screen.getByTestId('parking-history-confirm-delete-all'));
    await waitFor(() => expect(toast.showError).toHaveBeenCalled());
    expect(screen.getByText('Completed')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('parking-history-delete-all')).toHaveFocus());
  });
});