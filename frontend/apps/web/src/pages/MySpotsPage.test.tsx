import type { CaseAboutMe, Spot, SpotRejection } from '@parkio/types';
import { getSpotStatusVisual } from '@parkio/ui';
import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parkingKeys } from '@/data/keys';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { MySpotsPage } from './MySpotsPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

const spot: Spot = {
  id: '0b8f6c3a-0000-0000-0000-0000000000s1',
  mediaId: '0b8f6c3a-0000-0000-0000-0000000000m1',
  latitude: 41.01,
  longitude: 28.97,
  addressText: '12 Curb Lane',
  description: 'Shaded street spot',
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'LEGAL',
  violationReasons: [],
  status: 'ACTIVE',
  expiresAt: '2026-06-13T12:00:00Z',
  createdAt: '2026-06-13T10:00:00Z',
  updatedAt: '2026-06-13T10:00:00Z',
  ownerUserId: '0b8f6c3a-0000-0000-0000-0000000000u1',
  confidenceScore: 80,
  verificationCount: 2,
  filledReportCount: 0,
};

function useMySpotsHandlers(spots: Spot[], decisions: unknown[] = []) {
  const reads = { decisions: 0 };
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/parking/my-spots`, () => HttpResponse.json(spots)),
    http.get(`${API_BASE}/moderation/cases/me`, () => {
      reads.decisions += 1;
      return HttpResponse.json(decisions);
    }),
  );
  return reads;
}

describe('MySpotsPage', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('picks up a moderation decision while the page stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/parking/my-spots`, () => {
        reads += 1;
        if (reads === 1) return HttpResponse.json([{ ...spot, status: 'PENDING_REVIEW', expiresAt: null }]);
        if (reads === 2) return HttpResponse.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 });
        return HttpResponse.json([spot]);
      }),
    );
    renderWithProviders(<MySpotsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/my-spots'],
    });

    expect(await screen.findByText('Under review')).toBeInTheDocument();

    // A failed refresh keeps the card on screen.
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    await vi.waitFor(() => expect(reads).toBe(2));
    expect(screen.getByRole('link', { name: '12 Curb Lane' })).toBeInTheDocument();
    // The page says so, instead of showing old cards as current (WM-6).
    expect(await screen.findByText("Couldn't refresh this page. It may be out of date.")).toBeInTheDocument();

    // The next successful read shows the decision.
    await act(async () => {
      vi.advanceTimersByTime(31_000);
    });
    expect(await screen.findByText('Active')).toBeInTheDocument();
    expect(screen.queryByTestId('refresh-failed')).not.toBeInTheDocument();
  });

  it('reads the list again from the notice of a failed refresh (WM-6)', async () => {
    useMySpotsHandlers([spot]);
    const { queryClient } = renderWithProviders(<MySpotsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/my-spots'],
    });
    await screen.findByText('Active');

    failNextRead('/parking/my-spots');
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: parkingKeys.mySpots() });
    });
    const notice = await screen.findByTestId('refresh-failed');
    fireEvent.click(within(notice).getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(screen.queryByTestId('refresh-failed')).not.toBeInTheDocument());
  });

  it('counts down while the list stays the same (WM-5)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const now = Date.now();
    useMySpotsHandlers([
      {
        ...spot,
        updatedAt: new Date(now).toISOString(),
        expiresAt: new Date(now + 18.5 * 60_000).toISOString(),
      },
    ]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });
    expect(await screen.findByText(/18m left/)).toBeInTheDocument();
    expect(screen.getByText(/Fresh · updated just now/)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(11 * 60_000);
    });
    expect(screen.getByText(/7m left/)).toBeInTheDocument();
    expect(screen.getByText(/Recent · updated 11m ago/)).toBeInTheDocument();

    // Past the end on this clock, and the server still lists it: its status decides, not the clock.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9 * 60_000);
    });
    expect(screen.getByText('Active')).toBeInTheDocument();
    expect(screen.getByText(/<1m left/)).toBeInTheDocument();
    expect(screen.queryByText(/Expired/)).not.toBeInTheDocument();
  });

  it('shows the empty state when no spots have been shared', async () => {
    useMySpotsHandlers([]);
    renderWithProviders(<MySpotsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/my-spots'],
    });

    expect(await screen.findByText('No spots yet')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Share your first spot/ })).toHaveAttribute(
      'href',
      '/upload',
    );
  });

  it('renders a shared spot with status and owner signals', async () => {
    useMySpotsHandlers([spot]);
    renderWithProviders(<MySpotsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/my-spots'],
    });

    expect(await screen.findByRole('link', { name: '12 Curb Lane' })).toBeInTheDocument();
    expect(screen.getByText(/2 verifications/)).toBeInTheDocument();
    expect(screen.getByText(/Confidence 80/)).toBeInTheDocument();
  });

  it('says why a rejected spot was not published, and shows no missing lifetime', async () => {
    useMySpotsHandlers([
      {
        ...spot,
        status: 'REJECTED',
        expiresAt: null,
        rejection: {
          code: 'MANUAL_MODERATOR_REJECTION',
          message: 'Internal note',
          source: 'MODERATOR',
          rejectedAt: '2026-06-13T11:00:00Z',
          rejectedBy: null,
          policyVersion: null,
        },
      },
      {
        ...spot,
        id: `${spot.id.slice(0, -1)}7`,
        addressText: '7 Hill Street',
        status: 'REJECTED',
        expiresAt: null,
        rejection: {
          code: 'FUTURE_CODE',
          message: 'Internal text',
          source: 'AI_POLICY',
          rejectedAt: '2026-06-13T11:00:00Z',
          rejectedBy: null,
          policyVersion: null,
        },
      },
    ]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    expect(await screen.findByText(/rejected by a moderator/i)).toBeInTheDocument();
    expect(screen.queryByText('Internal text')).not.toBeInTheDocument();
    expect(screen.queryByText(/—/)).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[1]).toHaveTextContent(/rejected under the validation policy/);
  });

  it('links to the spot page when the list does not carry the rejection, and keeps the review-failed sentence', async () => {
    useMySpotsHandlers([
      { ...spot, status: 'REJECTED', expiresAt: null },
      { ...spot, id: `${spot.id.slice(0, -1)}8`, addressText: '8 Bay Road', status: 'REVIEW_FAILED', expiresAt: null },
    ]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    expect(await screen.findByRole('link', { name: 'See the reason' })).toHaveAttribute('href', `/spots/${spot.id}`);
    expect(screen.getByText(/was not reviewed in time, so it was not published/i)).toBeInTheDocument();
  });

  it('says that an expired spot was published, and does not show it like a refused one', async () => {
    useMySpotsHandlers([
      { ...spot, status: 'EXPIRED' },
      { ...spot, id: `${spot.id.slice(0, -1)}6`, addressText: '6 Dock Lane', status: 'REJECTED', expiresAt: null },
    ]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    const [expired, rejected] = await screen.findAllByRole('listitem');
    expect(expired).toHaveTextContent('Shown on the map; its listing has ended.');
    expect(rejected).not.toHaveTextContent(/shown on the map/i);
    expect(getSpotStatusVisual('EXPIRED').className).toBe(getSpotStatusVisual('FILLED').className);
    expect(getSpotStatusVisual('EXPIRED').className).not.toMatch(/error/);
    expect(getSpotStatusVisual('REJECTED').className).toMatch(/error/);
  });

  it.each([
    ['PENDING_VALIDATION', 'Your photo is being checked', null, null],
    ['PENDING_REVIEW', 'Waiting for a moderator', null, null],
    ['ACTIVE', 'On the map; other drivers can see it.', 'Show 12 Curb Lane on map', `/map?lat=41.01&lng=28.97&spot=${spot.id}`],
    ['VERIFIED', 'another driver confirmed', 'Show 12 Curb Lane on map', `/map?lat=41.01&lng=28.97&spot=${spot.id}`],
    ['SUSPICIOUS', 'after two it leaves the map', null, null],
    ['FILLED', 'taken', null, null],
    ['REVIEW_FAILED', 'not reviewed in time', 'Share a spot', '/upload'],
  ] as const)('says what a %s spot means and what to do next (E2E-WC-14)', async (status, note, action, href) => {
    const dated = status === 'ACTIVE' || status === 'VERIFIED' || status === 'SUSPICIOUS' || status === 'FILLED';
    useMySpotsHandlers([{ ...spot, status, expiresAt: dated ? spot.expiresAt : null }]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    const item = await screen.findByRole('listitem');
    expect(item).toHaveTextContent(note);
    expect(item).not.toHaveTextContent(/— ·|ends —/);
    const links = within(item).getAllByRole('link');
    expect(links[0]).toHaveAccessibleName('12 Curb Lane');
    if (action) {
      expect(within(item).getByRole('link', { name: action })).toHaveAttribute('href', href);
    } else {
      expect(links).toHaveLength(1);
    }
  });

  it('tells a reported spot that is still listed from one that left the map (MM-11)', async () => {
    const reported: Spot = {
      ...spot,
      status: 'SUSPICIOUS',
      expiresAt: new Date(Date.now() + 5.5 * 60_000).toISOString(),
    };
    useMySpotsHandlers([
      { ...reported, communityWarning: 'MAYBE_TAKEN' },
      { ...reported, id: `${spot.id.slice(0, -1)}7`, addressText: '7 Pier Street', communityWarning: null },
    ]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    const [warned, removed] = await screen.findAllByRole('listitem');
    expect(warned).toHaveTextContent('A driver reported that this spot may be taken.');
    expect(warned).toHaveTextContent('After one report it stays on the map with a warning');
    expect(warned).toHaveTextContent('5m left');
    expect(removed).toHaveTextContent('A problem was reported with this spot; it is no longer on the map.');
    expect(removed).not.toHaveTextContent('it stays on the map');
    expect(removed).not.toHaveTextContent('left');
  });

  it('says of a spot that is over when it ended, not when it expires (LK-20)', async () => {
    useMySpotsHandlers([
      { ...spot, status: 'EXPIRED' },
      { ...spot, id: `${spot.id.slice(0, -1)}5`, addressText: '5 Pier Street', expiresAt: new Date(Date.now() + 5.5 * 60_000).toISOString() },
    ]);
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    const [over, listed] = await screen.findAllByRole('listitem');
    expect(over).toHaveTextContent(/ended .*2026/);
    expect(over).not.toHaveTextContent('expires');
    expect(listed).toHaveTextContent(/5m left · expires /);
  });

  it('lists each shared spot as a list item', async () => {
    useMySpotsHandlers([spot, { ...spot, id: `${spot.id.slice(0, -1)}9`, addressText: '9 Pier Road' }]);
    renderWithProviders(<MySpotsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/my-spots'],
    });

    await screen.findByRole('link', { name: '9 Pier Road' });
    const list = screen.getByRole('list');
    expect(list.children).toHaveLength(2);
    expect([...list.children].every((child) => child.tagName === 'LI')).toBe(true);
  });
});

const decision: CaseAboutMe = {
  id: '0b8f6c3a-0000-0000-0000-0000000000c1',
  reason: 'FAKE_PHOTO',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-06-13T13:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: spot.id,
  appealDeadline: '2026-07-13T13:00:00Z',
};

const decisionPage = `/reports?caseId=${decision.id}`;

function renderPage() {
  return renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });
}

describe('MySpotsPage with a refused spot (PG-3, PG-11)', () => {
  const byModerator: SpotRejection = {
    code: 'MANUAL_MODERATOR_REJECTION',
    message: 'Kayıt bir moderatör tarafından reddedildi.',
    source: 'MODERATOR',
    rejectedAt: '2026-06-13T11:00:00Z',
    rejectedBy: null,
    policyVersion: null,
    moderatorNote: null,
  };
  const refusedByModerator: Spot = { ...spot, status: 'REJECTED', rejection: byModerator };
  const refusedByCheck: Spot = {
    ...spot,
    status: 'REJECTED',
    expiresAt: null,
    rejection: { ...byModerator, code: 'IMAGE_TOO_DARK', source: 'AI_POLICY' },
  };

  it('says after an automatic refusal that the place can be shared again with a new photo', async () => {
    const reads = useMySpotsHandlers([refusedByCheck], [decision]);
    const { queryClient } = renderPage();

    const item = await screen.findByRole('listitem');
    expect(item).toHaveTextContent(
      'The photo is too dark to evaluate.You can share the same place again with a new photo.',
    );
    expect(within(item).getByRole('link', { name: 'Share a spot' })).toHaveAttribute('href', '/upload');
    // Nobody decided anything about the owner.
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(reads.decisions).toBe(0);
  });

  it('says why a moderator took a live spot down, and where to appeal', async () => {
    useMySpotsHandlers([refusedByModerator], [decision]);
    renderPage();

    expect(await screen.findByText('Reason: Fake photo.')).toBeInTheDocument();
    const item = screen.getByRole('listitem');
    expect(item).toHaveTextContent('The submission was rejected by a moderator.');
    expect(item).not.toHaveTextContent(/after its listing ended|with a new photo/);
    expect(within(item).getByRole('link', { name: 'Appeal this decision' })).toHaveAttribute('href', decisionPage);
  });

  it('adds nothing to a refusal in the review queue, which is no decision about the owner', async () => {
    const reads = useMySpotsHandlers([refusedByModerator], [{ ...decision, spotId: `${spot.id.slice(0, -1)}9` }]);
    const { queryClient } = renderPage();

    await waitFor(() => expect(reads.decisions).toBe(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const item = await screen.findByRole('listitem');
    expect(item).toHaveTextContent('The submission was rejected by a moderator.');
    expect(item).not.toHaveTextContent(/Reason:|new photo/);
    expect(within(item).getAllByRole('link')).toHaveLength(1);
  });
});

describe('MySpotsPage with a rejection that came after the listing ended (D-B6)', () => {
  it.each(['EXPIRED', 'FILLED'] as const)('says why on the %s spot, and where to appeal', async (status) => {
    const other = { ...spot, id: `${spot.id.slice(0, -1)}6`, addressText: '6 Dock Lane' };
    useMySpotsHandlers([{ ...spot, status }, { ...other, status }], [decision]);
    renderPage();

    expect(
      await screen.findByText('A moderator rejected this spot after its listing ended. Reason: Fake photo.'),
    ).toBeInTheDocument();
    const [rejected, untouched] = screen.getAllByRole('listitem');
    if (status === 'EXPIRED') expect(rejected).toHaveTextContent('Shown on the map; its listing has ended.');
    expect(within(rejected!).getByRole('link', { name: 'Appeal this decision' })).toHaveAttribute('href', decisionPage);
    expect(untouched).not.toHaveTextContent(/moderator/);
  });

  it('links to the decision when it cannot be appealed any more', async () => {
    useMySpotsHandlers(
      [{ ...spot, status: 'EXPIRED' }],
      [{ ...decision, appealable: false, appealStatus: 'REJECTED' }],
    );
    renderPage();

    expect(await screen.findByRole('link', { name: 'See the decision' })).toHaveAttribute('href', decisionPage);
    expect(screen.queryByRole('link', { name: 'Appeal this decision' })).not.toBeInTheDocument();
  });

  it('names a misuse in the words for the person it is about', async () => {
    useMySpotsHandlers([{ ...spot, status: 'EXPIRED' }], [{ ...decision, reason: 'ABUSE_REPORT' }]);
    renderPage();

    expect(await screen.findByText(/Reason: Misuse of the service\.$/)).toBeInTheDocument();
  });

  it.each(['AI_UNCERTAIN', 'SOMETHING_NEW'])('gives no reason it cannot name (%s)', async (reason) => {
    useMySpotsHandlers([{ ...spot, status: 'EXPIRED' }], [{ ...decision, reason }]);
    renderPage();

    expect(await screen.findByText('A moderator rejected this spot after its listing ended.')).toBeInTheDocument();
    expect(screen.queryByText(/Reason|Unknown|SOMETHING_NEW/)).not.toBeInTheDocument();
  });

  it.each([
    ['an appeal took the decision back', { appealable: false, appealStatus: 'ACCEPTED' }],
    ['the decision is about the account', { targetType: 'USER', spotId: null }],
    ['the decision is one this build does not know', { resolutionAction: 'SOMETHING_NEW' }],
  ])('stays an ended spot when %s', async (_case, change) => {
    const reads = useMySpotsHandlers([{ ...spot, status: 'EXPIRED' }], [{ ...decision, ...change }]);
    renderPage();

    await waitFor(() => expect(reads.decisions).toBe(1));
    expect(await screen.findByText('Shown on the map; its listing has ended.')).toBeInTheDocument();
    expect(screen.queryByText(/moderator/)).not.toBeInTheDocument();
  });

  it('keeps the page as it is when the decisions cannot be read', async () => {
    useMySpotsHandlers([{ ...spot, status: 'EXPIRED' }]);
    let failed = 0;
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () => {
        failed += 1;
        return HttpResponse.json({ code: 'SERVICE_UNAVAILABLE' }, { status: 503 });
      }),
    );
    renderPage();

    await waitFor(() => expect(failed).toBeGreaterThan(0));
    expect(await screen.findByText('Shown on the map; its listing has ended.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('asks for the decisions only when a listing has ended', async () => {
    const reads = useMySpotsHandlers([spot, { ...spot, id: `${spot.id.slice(0, -1)}6`, status: 'PENDING_REVIEW' }]);
    const { queryClient } = renderPage();

    expect(await screen.findAllByRole('listitem')).toHaveLength(2);
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(reads.decisions).toBe(0);
  });
});

describe('MySpotsPage after a failed read (E2E-WE-41)', () => {
  it('offers a retry that refetches the list', async () => {
    useMySpotsHandlers([spot]);
    failNextRead('/parking/my-spots');
    renderWithProviders(<MySpotsPage />, { authRoles: ['USER'], initialEntries: ['/my-spots'] });

    expect(await screen.findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByTestId('refresh-failed')).not.toBeInTheDocument();
    await pressRetry();
    expect(await screen.findByRole('link', { name: '12 Curb Lane' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
