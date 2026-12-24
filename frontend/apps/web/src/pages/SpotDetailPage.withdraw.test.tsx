import type { PublicSpot } from '@parkio/types';
import type { QueryClient } from '@tanstack/react-query';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { parkingKeys } from '@/data/keys';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { SpotDetailPage } from './SpotDetailPage';

// Leaflet needs real DOM sizing/canvas that jsdom lacks; the map is not under test here.
vi.mock('@/components/map/SpotMap', () => ({ SpotMap: () => <div data-testid="spot-map" /> }));

const SPOT_ID = '0b8f6c3a-0000-0000-0000-000000000001';

/** The spot as its owner reads it from a server that can take it back. */
const ownSpot: PublicSpot = {
  id: SPOT_ID,
  mediaId: '0b8f6c3a-0000-0000-0000-000000000002',
  latitude: 41.01,
  longitude: 29.02,
  addressText: 'Test Street 1',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: new Date(Date.now() + 2 * 3_600_000).toISOString(),
  createdAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  viewerOwnsSpot: true,
  endReason: null,
};
const withdrawn: Partial<PublicSpot> = {
  status: 'EXPIRED',
  endReason: 'WITHDRAWN_BY_OWNER',
  expiresAt: '2026-06-11T09:30:00Z',
};

/** What the server holds; the tests change it as another window or the server itself would. */
let stored: PublicSpot;
let sent: number;

/** The answer to a withdrawal does not say whose spot it is. */
const answer = () => HttpResponse.json({ ...stored, viewerOwnsSpot: undefined });
const refuse = (status: number, code: string) =>
  HttpResponse.json(apiErrorBody(code, 'Internal text'), { status });

/** `arrives`: what the server does with the command and answers. */
function serve(patch: Partial<PublicSpot> = {}, arrives: () => Response | Promise<Response> = takeBack) {
  stored = { ...ownSpot, ...patch };
  server.use(
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => HttpResponse.json(stored)),
    http.get(`${API_BASE}/parking/my-spots/${SPOT_ID}`, () => HttpResponse.json(stored)),
    http.get(`${API_BASE}/parking/spots/${SPOT_ID}/media-access-url`, () =>
      HttpResponse.json({
        spotId: SPOT_ID,
        mediaId: ownSpot.mediaId,
        accessUrl: 'https://signed.example/photo.jpg',
        expiresAt: '2026-06-11T10:05:00Z',
      }),
    ),
    http.get(`${API_BASE}/moderation/cases/me`, () => HttpResponse.json([])),
    http.post(`${API_BASE}/parking/spots/${SPOT_ID}/withdraw`, () => {
      sent += 1;
      return arrives();
    }),
  );
}
function takeBack() {
  stored = { ...stored, ...withdrawn };
  return answer();
}

function renderPage() {
  return renderWithProviders(
    <main>
      <Routes>
        <Route path="/spots/:spotId" element={<SpotDetailPage />} />
        <Route path="*" element={<h1>Another page</h1>} />
      </Routes>
    </main>,
    { authRoles: ['USER'], initialEntries: [`/spots/${SPOT_ID}`] },
  );
}

/** The spot changes on the server, and the page reads it again. */
async function change(queryClient: QueryClient, patch: Partial<PublicSpot>) {
  stored = { ...stored, ...patch };
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: parkingKeys.spot(SPOT_ID), exact: true });
    // The page hears of the answer a task later.
    await new Promise((resolve) => setTimeout(resolve));
  });
}

const offer = () => screen.queryByRole('button', { name: 'Withdraw listing' });
const question = () => screen.getByRole('dialog', { name: 'Withdraw this listing?' });
const actions = () => screen.getByRole('heading', { name: 'Actions' });

/** Opens the question and answers it with yes. */
async function withdraw(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: 'Withdraw listing' }));
  await user.click(within(question()).getByRole('button', { name: 'Withdraw' }));
}

beforeEach(() => {
  sent = 0;
  vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
  vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
});

describe('taking an own spot back on its page (PG-2)', () => {
  it('asks first, takes it back once, and shows it as withdrawn without a countdown', async () => {
    serve();
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Withdraw listing' }));
    expect(question()).toHaveAccessibleDescription(
      'The spot leaves the map; other drivers no longer see it or its photo. You keep the points you earned. ' +
        'This cannot be undone. To share the same place again, you need a new photo.',
    );
    expect(sent).toBe(0);
    expect(screen.getAllByText(/hours? left|h left|m left/)).not.toHaveLength(0);
    await user.click(within(question()).getByRole('button', { name: 'Withdraw' }));

    expect(await screen.findByText('You withdrew this listing; it is not on the map.')).toBeInTheDocument();
    expect(screen.getByText('Withdrawn')).toBeInTheDocument();
    expect(screen.getByText(/^Status: Withdrawn\./)).toBeInTheDocument();
    expect(screen.queryByText('Expired')).not.toBeInTheDocument();
    expect(screen.queryByText(/hours? left|h left|m left/)).not.toBeInTheDocument();
    expect(offer()).not.toBeInTheDocument();
    expect(sent).toBe(1);
    expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Your listing was withdrawn.');
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it.each([
    ['PENDING_VALIDATION', 'The spot will not go live on the map, and it earns no points.'],
    ['PENDING_REVIEW', 'The spot will not go live on the map, and it earns no points.'],
    ['VERIFIED', 'The spot leaves the map; other drivers no longer see it or its photo. You keep the points you earned.'],
    ['SUSPICIOUS', 'The spot leaves the map; other drivers no longer see it or its photo. You keep the points you earned.'],
  ] as const)('says what becomes of the spot and its points: %s', async (status, words) => {
    serve({
      status,
      ...(status.startsWith('PENDING') && { expiresAt: null }),
      ...(status === 'SUSPICIOUS' && { communityWarning: 'MAYBE_TAKEN' }),
    });
    renderPage();

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Withdraw listing' }));

    expect(within(question()).getByText(words)).toBeInTheDocument();
  });

  it('does not say that a spot leaves the map which two reports have already taken off it', async () => {
    serve({ status: 'SUSPICIOUS', communityWarning: null });
    renderPage();

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Withdraw listing' }));

    expect(
      within(question()).getByText(
        'The spot is not on the map now; withdrawing ends the listing for good. You keep the points you earned.',
      ),
    ).toBeInTheDocument();
  });

  it('is offered only to the owner, for a spot that is not over, by a server that can do it', async () => {
    // The answer to anybody else carries `endReason: null` as well.
    serve({ viewerOwnsSpot: false });
    const { queryClient } = renderPage();
    expect(await screen.findByRole('button', { name: 'I parked here' })).toBeInTheDocument();
    expect(offer()).not.toBeInTheDocument();

    // The last one is an older server, which does not send the field.
    for (const over of [
      { status: 'FILLED' },
      { status: 'EXPIRED' },
      { status: 'REJECTED' },
      { status: 'REVIEW_FAILED' },
      { endReason: undefined },
    ] as const) {
      await change(queryClient, ownSpot);
      expect(offer()).toBeInTheDocument();
      await change(queryClient, over);
      expect(screen.getByText('You shared this spot')).toBeInTheDocument();
      expect.soft(offer(), JSON.stringify(over)).not.toBeInTheDocument();
    }
  });

  it('keeps the keyboard with the question, and goes on at the heading of the card', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    serve({}, async () => {
      await released;
      return takeBack();
    });
    renderPage();
    const user = userEvent.setup();

    (await screen.findByRole('button', { name: 'Withdraw listing' })).focus();
    await user.keyboard('{Enter}');
    // The answer that changes nothing comes first.
    await waitFor(() => expect(within(question()).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(offer()).toHaveFocus());

    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(question()).getByRole('button', { name: 'Cancel' })).toHaveFocus());
    await user.tab({ shift: true });
    await user.keyboard('{Enter}{Enter}');
    const yes = await within(question()).findByRole('button', { name: 'Withdrawing…' });
    expect(yes).toHaveFocus();
    expect(yes).toHaveAttribute('aria-busy', 'true');
    // It is on its way: neither Escape nor "Cancel" can still stop it.
    await user.keyboard('{Escape}');
    await user.click(within(question()).getByRole('button', { name: 'Cancel' }));
    expect(question()).toBeInTheDocument();
    act(() => yes.focus());
    release();

    await screen.findByText('Withdrawn');
    expect(actions()).toHaveFocus();
    expect(sent).toBe(1);
  });

  it.each([
    [
      'SPOT_NOT_WITHDRAWABLE',
      { status: 'FILLED' },
      'Your listing changed in the meantime and can no longer be withdrawn. The spot is already off the map, so there is nothing more to do.',
    ],
    [
      'SPOT_EXPIRED',
      { status: 'EXPIRED' },
      'Your listing expired in the meantime. The spot is already off the map, so there is nothing more to do.',
    ],
  ] as const)('says once what to do after the refusal %s, and reads the spot again', async (code, changed, words) => {
    serve({}, () => {
      stored = { ...stored, ...changed };
      return refuse(409, code);
    });
    renderPage();
    await withdraw();

    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    expect(await screen.findByText(/^Status: (Filled|Expired)\./)).toBeInTheDocument();
    expect(offer()).not.toBeInTheDocument();
    expect(actions()).toHaveFocus();
    // An expected refusal is a plain sentence: no code, no trace id.
    expect(screen.queryByText(new RegExp(code))).not.toBeInTheDocument();
    expect(toast.showError).not.toHaveBeenCalled();
    expect(toast.showSuccess).not.toHaveBeenCalled();
  });

  it('takes the refusal back once the spot can be withdrawn after all', async () => {
    serve({}, () => {
      stored = { ...stored, status: 'FILLED' };
      return refuse(409, 'SPOT_NOT_WITHDRAWABLE');
    });
    const { queryClient } = renderPage();
    await withdraw();
    expect(await screen.findByRole('alert')).toHaveTextContent('can no longer be withdrawn');
    await waitFor(() => expect(offer()).not.toBeInTheDocument());

    // Whoever took the spot gives it back within the undo time.
    await change(queryClient, { status: 'ACTIVE' });

    expect(offer()).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });

  it('still says a refusal that comes after the spot was gone and back', async () => {
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    serve({}, async () => {
      await released;
      return refuse(429, 'RATE_LIMITED');
    });
    const { queryClient } = renderPage();
    await withdraw();
    await change(queryClient, { status: 'FILLED' });
    await change(queryClient, { status: 'ACTIVE' });
    release();

    expect(await screen.findByRole('alert')).toHaveTextContent('Too many attempts.');
  });

  it.each([
    ['an older server does not know the command', () => refuse(404, 'NOT_FOUND'), 'Withdrawing is not available right now. Try again a little later.'],
    ['too many requests were sent', () => refuse(429, 'RATE_LIMITED'), 'Too many attempts.'],
  ])('keeps the offer when %s', async (_, arrives, words) => {
    serve({}, arrives);
    renderPage();
    await withdraw();

    expect(await screen.findByRole('alert')).toHaveTextContent(words);
    await waitFor(() => expect(offer()).toHaveFocus());
    expect(toast.showError).not.toHaveBeenCalled();

    // The next press starts without the old failure.
    await userEvent.setup().click(offer()!);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('leaves the page of a share that is no longer in the account, and says where to look', async () => {
    serve({}, () => {
      server.use(http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => refuse(404, 'SPOT_NOT_FOUND')));
      return refuse(404, 'SPOT_NOT_FOUND');
    });
    renderPage();
    await withdraw();

    expect(await screen.findByRole('heading', { name: 'Spot not found' })).toBeInTheDocument();
    expect(toast.showError).toHaveBeenCalledExactlyOnceWith(
      'This listing is no longer in your account. My spots shows your current listings.',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The page has no heading of its own then, and goes on at its content.
    await waitFor(() => expect(screen.getByRole('main')).toHaveFocus());
  });

  it('says only once that the share is gone while the spot cannot be read again', async () => {
    serve({}, () => {
      server.use(http.get(`${API_BASE}/parking/spots/${SPOT_ID}`, () => delay('infinite')));
      return refuse(404, 'SPOT_NOT_FOUND');
    });
    renderPage();
    await withdraw();

    await waitFor(() => expect(toast.showError).toHaveBeenCalledOnce());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('finds out that it was taken back when the answer was lost', async () => {
    serve({}, () => {
      stored = { ...stored, ...withdrawn };
      return HttpResponse.error();
    });
    renderPage();
    await withdraw();

    expect(await screen.findByText('Withdrawn')).toBeInTheDocument();
    expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Your listing was withdrawn.');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says that it could not be confirmed when nothing arrived, and lets the owner try again', async () => {
    let lost = true;
    serve({}, () => (lost ? HttpResponse.error() : takeBack()));
    renderPage();
    const user = userEvent.setup();
    await withdraw(user);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "We couldn't confirm that your listing was withdrawn. Check your connection and try again.",
    );
    expect(toast.showError).not.toHaveBeenCalled();
    lost = false;
    await withdraw(user);

    expect(await screen.findByText('Withdrawn')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(sent).toBe(2);
  });

  it('takes the failure away once the spot turns out to be withdrawn', async () => {
    serve({}, () => HttpResponse.error());
    const { queryClient } = renderPage();
    await withdraw();
    expect(await screen.findByRole('alert')).toBeInTheDocument();

    stored = { ...stored, ...withdrawn };
    await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.spot(SPOT_ID), exact: true }));

    expect(await screen.findByText('Withdrawn')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it.each([
    ['taken back', () => takeBack(), 'showSuccess', 'Your listing was withdrawn.'],
    [
      'refused',
      () => refuse(409, 'SPOT_EXPIRED'),
      'showError',
      'Your listing expired in the meantime. The spot is already off the map, so there is nothing more to do.',
    ],
    [
      'lost',
      () => HttpResponse.error(),
      'showError',
      "We couldn't confirm that your listing was withdrawn. Check your connection and try again.",
    ],
  ] as const)('tells an owner who has left the page that it was %s', async (_, arrives, kind, words) => {
    serve({}, async () => {
      await delay(50);
      return arrives();
    });
    const { router } = renderPage();
    await withdraw();
    await act(() => router.navigate('/elsewhere'));
    expect(await screen.findByRole('heading', { name: 'Another page' })).toBeInTheDocument();

    await waitFor(() => expect(toast[kind]).toHaveBeenCalledExactlyOnceWith(words));
    expect(toast[kind === 'showError' ? 'showSuccess' : 'showError']).not.toHaveBeenCalled();
  });

  it('closes the question when the spot was taken back in another window', async () => {
    serve();
    const { queryClient } = renderPage();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Withdraw listing' }));
    await waitFor(() => expect(within(question()).getByRole('button', { name: 'Cancel' })).toHaveFocus());

    stored = { ...stored, ...withdrawn };
    await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.spot(SPOT_ID), exact: true }));

    expect(await screen.findByText('Withdrawn')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(actions()).toHaveFocus();
    expect(sent).toBe(0);
  });

  it('leaves the keyboard where the owner is when the button goes away', async () => {
    serve();
    const { queryClient } = renderPage();
    await screen.findByRole('button', { name: 'Withdraw listing' });
    const elsewhere = screen.getByRole('link', { name: 'Back to map' });
    act(() => elsewhere.focus());
    // React gives a focus back that moved while it changed the page: a screen reader would hear both moves.
    const moved = vi.fn();
    elsewhere.addEventListener('blur', moved);

    stored = { ...stored, ...withdrawn };
    await act(() => queryClient.refetchQueries({ queryKey: parkingKeys.spot(SPOT_ID), exact: true }));

    expect(await screen.findByText('Withdrawn')).toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
    expect(moved).not.toHaveBeenCalled();
  });

  it('asks and answers in Turkish', async () => {
    await withLocale('tr');
    serve();
    renderPage();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Paylaşımı geri çek' }));
    const asked = screen.getByRole('dialog', { name: 'Paylaşım geri çekilsin mi?' });
    expect(asked).toHaveAccessibleDescription(
      'Park yeri haritadan kalkar; diğer sürücüler yeri ve fotoğrafını artık göremez. Kazandığınız puanlar sizde kalır. ' +
        'Bu işlem geri alınamaz. Aynı yeri yeniden paylaşmak için yeni bir fotoğraf gerekir.',
    );
    await user.click(within(asked).getByRole('button', { name: 'Geri çek' }));

    expect(await screen.findByText('Bu paylaşımı geri çektiniz; yer haritada gösterilmiyor.')).toBeInTheDocument();
    expect(screen.getByText('Geri çekildi')).toBeInTheDocument();
    expect(toast.showSuccess).toHaveBeenCalledExactlyOnceWith('Paylaşımınız geri çekildi.');
  });
});
