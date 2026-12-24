import type { AuthRoleName, ModerationCase, SharerCaseLink, SpotReviewQueueItem } from '@parkio/types';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { delay, http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { ERASED_USER_SENTINEL } from './ModerationPage.actions';
import { ModerationPage } from './ModerationPage';

const SPOT_ID = '0b8f6c3a-0000-4000-8000-0000000000c2';
const SPOT_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c1';
const ACCOUNT_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000c3';
const COLLEAGUE_ID = 'c0113a90-0000-4000-8000-0000000000a3';
// Its first characters stand in no other id: the page may not show even those too early.
const SHARER_ID = 'a5a5a5a5-0000-4000-8000-0000000000a2';

const spotCase: ModerationCase = {
  id: SPOT_CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: SPOT_ID,
  reason: 'FAKE_PHOTO',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 1,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-12-20T09:00:00Z',
  updatedAt: '2026-12-20T09:00:00Z',
  resolvedAt: null,
};

const accountCase: ModerationCase = {
  ...spotCase,
  id: ACCOUNT_CASE_ID,
  targetType: 'USER',
  targetId: SHARER_ID,
  reason: 'ABUSE_REPORT',
  reportCount: 0,
};

const link: SharerCaseLink = {
  caseId: ACCOUNT_CASE_ID,
  originCaseId: SPOT_CASE_ID,
  parkingSpotId: SPOT_ID,
  reason: 'ABUSE_REPORT',
  openedBy: COLLEAGUE_ID,
  openedAt: '2026-12-21T10:00:00Z',
};

const waitingSpot: SpotReviewQueueItem = {
  id: SPOT_ID,
  mediaId: '0b8f6c3a-0000-4000-8000-0000000000d1',
  latitude: 41.01,
  longitude: 29.02,
  addressText: 'Queue Street 1',
  description: null,
  manualLocationEdited: false,
  suitableVehicleTypes: ['SEDAN'],
  parkingContext: 'STREET_PARKING',
  legalStatus: 'UNCERTAIN',
  violationReasons: [],
  status: 'PENDING_REVIEW',
  createdAt: '2026-12-20T09:00:00Z',
  publishableUntil: '2999-01-01T00:00:00Z',
  submittedByYou: false,
};

interface Served {
  cases?: ModerationCase[];
  queue?: SpotReviewQueueItem[];
  /** What each case shows as its links before anybody takes the step. */
  links?: Record<string, SharerCaseLink[]>;
  /** The answer to the step; without one it opens `accountCase` (201). */
  answer?: () => Response;
}

/** The two services as the page sees them. Lists the reads of links and the steps that were sent. */
function serveModeration({ cases = [spotCase], queue = [], links = {}, answer }: Served = {}) {
  const read: string[] = [];
  const sent: { to: string; body: unknown }[] = [];
  const stored = { ...links };
  const listed = [...cases];
  const known = [...cases, accountCase];
  const takeStep = async (request: Request, originCaseId: string | null) => {
    sent.push({ to: new URL(request.url).pathname.replace(/^.*\/moderation/, ''), body: await request.json() });
    // As over a network: the answer comes after the page has drawn that it waits.
    await delay(20);
    if (answer) return answer();
    const step = { ...link, originCaseId };
    stored[ACCOUNT_CASE_ID] = [step];
    if (originCaseId) stored[originCaseId] = [step];
    listed.push(accountCase);
    return HttpResponse.json(accountCase, { status: 201 });
  };
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json(listed)),
    http.get(`${API_BASE}/moderation/appeals`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/reports`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json(queue)),
    http.get(`${API_BASE}/parking/spots/:spotId`, () =>
      HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Gone.'), { status: 404 }),
    ),
    http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, () =>
      HttpResponse.json(apiErrorBody('SPOT_NOT_FOUND', 'Gone.'), { status: 404 }),
    ),
    http.get(`${API_BASE}/moderation/cases/:caseId/reports`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/cases/:caseId`, ({ params }) => {
      const found = known.find((each) => each.id === params.caseId);
      return found
        ? HttpResponse.json(found)
        : HttpResponse.json(apiErrorBody('CASE_NOT_FOUND', 'Unknown.'), { status: 404 });
    }),
    http.get(`${API_BASE}/moderation/cases/:caseId/sharer-cases`, ({ params }) => {
      read.push(String(params.caseId));
      return HttpResponse.json(stored[String(params.caseId)] ?? []);
    }),
    http.post(`${API_BASE}/moderation/cases/:caseId/sharer-cases`, ({ params, request }) =>
      takeStep(request, String(params.caseId)),
    ),
    http.post(`${API_BASE}/moderation/spot-reviews/:spotId/sharer-cases`, ({ request }) => takeStep(request, null)),
  );
  return { read, sent };
}

const renderPage = (role: AuthRoleName = 'ADMIN') =>
  renderWithProviders(<ModerationPage />, { authRoles: [role], initialEntries: ['/admin/moderation'] });

const OPEN = 'Open a case about the person';

/** Chooses a case in the list; answers the detail beside it. */
async function showCase(name: RegExp): Promise<HTMLElement> {
  await userEvent.click(await screen.findByRole('button', { name }));
  return screen.getByRole('region', { name: 'Case detail' });
}

/** Presses the step and chooses a reason; answers the confirmation, not yet confirmed. */
async function openConfirmation(place: HTMLElement, reason: string): Promise<HTMLElement> {
  await userEvent.click(await within(place).findByRole('button', { name: OPEN }));
  const dialog = screen.getByRole('dialog', { name: 'Open a case about the person who shared this spot?' });
  await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Reason' }), reason);
  return dialog;
}

const confirmIn = (dialog: HTMLElement) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Open the case' }));

// PG-18: a spot's case decides about the spot only, so nothing could be done about the person behind it.
describe('ModerationPage case about the person who shared a spot', () => {
  it('opens it from the case about the spot, and shows whose account it is only there', async () => {
    const { sent } = serveModeration();
    const { queryClient } = renderPage();
    // As in the app: a read stays good for a while, so the step itself has to refresh what it changed.
    queryClient.setDefaultOptions({ queries: { retry: false, staleTime: 30_000 } });
    const detail = await showCase(/Fake photo/);

    await userEvent.click(await within(detail).findByRole('button', { name: OPEN }));
    const dialog = screen.getByRole('dialog', { name: 'Open a case about the person who shared this spot?' });
    expect(dialog).toHaveAccessibleDescription(/only the new case shows whose account it is/i);
    // The keyboard starts at the reason, and nothing is sent without one.
    const reason = within(dialog).getByRole('combobox', { name: 'Reason' });
    expect(reason).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Open the case' })).toBeDisabled();
    expect(within(reason).queryByRole('option', { name: 'AI could not decide' })).not.toBeInTheDocument();
    await userEvent.selectOptions(reason, 'Abuse or harassment');
    expect(document.body.innerHTML).not.toContain(SHARER_ID.slice(0, 8));

    await confirmIn(dialog);

    expect(await within(detail).findByText(SHARER_ID)).toBeInTheDocument();
    expect(sent).toEqual([{ to: `/cases/${SPOT_CASE_ID}/sharer-cases`, body: { reason: 'ABUSE_REPORT' } }]);
    expect(dialog).not.toBeInTheDocument();
    await waitFor(() => expect(detail).toHaveFocus());
    // What the spot's case could not do.
    const actions = within(within(detail).getByLabelText(/Resolve with action/)).getAllByRole('option');
    expect(actions.map((action) => action.textContent)).toEqual(
      expect.arrayContaining(['Suspend user', 'Restore user', 'Deduct points', 'Reduce trust']),
    );
    expect(await screen.findByRole('button', { name: /Abuse or harassment/ })).toBeInTheDocument();

    await userEvent.click(await within(detail).findByRole('button', { name: 'Show the case about the spot' }));
    expect(await within(detail).findByText(SPOT_CASE_ID)).toBeInTheDocument();
    const opened = await within(detail).findByRole('list', { name: 'The person who shared it' });
    expect(opened).toHaveTextContent(/^Abuse or harassment/);
  });

  it('opens it from the review queue, where the spot still waits for its own decision', async () => {
    const { sent } = serveModeration({ cases: [], queue: [waitingSpot] });
    renderPage();
    const queue = await screen.findByRole('list', { name: 'Spots waiting for review' });
    const item = within(queue).getByRole('listitem');

    await confirmIn(await openConfirmation(item, 'Spam'));

    expect(await screen.findByText(SHARER_ID)).toBeInTheDocument();
    expect(sent).toEqual([{ to: `/spot-reviews/${SPOT_ID}/sharer-cases`, body: { reason: 'SPAM_BEHAVIOR' } }]);
    expect(within(item).getByRole('button', { name: 'Reject' })).toBeEnabled();
    // It came from no case: the way back leads to the spot.
    expect(await screen.findByRole('link', { name: 'Show the spot' })).toHaveAttribute('href', `/spots/${SPOT_ID}`);
  });

  /** The question about a spot in the queue, still open after a colleague decided about that spot. */
  async function openConfirmationThenLoseTheRow() {
    const { sent } = serveModeration({ cases: [], queue: [waitingSpot] });
    const { queryClient } = renderPage();
    const queue = await screen.findByRole('list', { name: 'Spots waiting for review' });
    const dialog = await openConfirmation(queue, 'Spam');
    server.use(http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json([])));
    await act(() => queryClient.refetchQueries());
    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
    return { dialog, sent };
  }

  it('goes on when a colleague takes the spot out of the queue meanwhile', async () => {
    const { dialog, sent } = await openConfirmationThenLoseTheRow();
    expect(within(dialog).getByRole('combobox', { name: 'Reason' })).toHaveValue('SPAM_BEHAVIOR');

    await confirmIn(dialog);
    expect(await screen.findByText(SHARER_ID)).toBeInTheDocument();
    expect(sent).toEqual([{ to: `/spot-reviews/${SPOT_ID}/sharer-cases`, body: { reason: 'SPAM_BEHAVIOR' } }]);
  });

  it('starts the keyboard at the title when it is cancelled and its button has gone', async () => {
    const { dialog, sent } = await openConfirmationThenLoseTheRow();

    await userEvent.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    expect(sent).toEqual([]);
  });

  it('says when the person already had an open case, and shows that one', async () => {
    const said = vi.spyOn(toast, 'showSuccess');
    serveModeration({ answer: () => HttpResponse.json({ ...accountCase, reason: 'SPAM_BEHAVIOR' }) });
    renderPage();

    await confirmIn(await openConfirmation(await showCase(/Fake photo/), 'Abuse or harassment'));

    expect(await screen.findByText(SHARER_ID)).toBeInTheDocument();
    expect(said).toHaveBeenCalledExactlyOnceWith(
      'There was already an open case about this person. This spot is now linked to it.',
    );
  });

  it.each([
    ['a closed case', { ...spotCase, status: 'RESOLVED', resolutionAction: 'REJECT', resolvedAt: spotCase.updatedAt }],
    ['a case about a photo', { ...spotCase, targetType: 'MEDIA' }],
  ] as [string, ModerationCase][])('offers it on %s too', async (_, shown) => {
    serveModeration({ cases: [shown] });
    renderPage();

    expect(await within(await showCase(/Fake photo/)).findByRole('button', { name: OPEN })).toBeEnabled();
  });

  it('lists the cases that were opened from the spot, with who did it but not about whom', async () => {
    serveModeration({ links: { [SPOT_CASE_ID]: [link] } });
    renderPage();
    const detail = await showCase(/Fake photo/);

    const list = await within(detail).findByRole('list', { name: 'The person who shared it' });
    const opened = within(list).getByRole('listitem');
    expect(opened).toHaveTextContent(/Abuse or harassment · .*2026.* · opened by c0113a90…/);
    expect(document.body.innerHTML).not.toContain(SHARER_ID.slice(0, 8));

    await userEvent.click(within(opened).getByRole('button', { name: 'Show the case about the person' }));
    expect(await within(detail).findByText(SHARER_ID)).toBeInTheDocument();
  });

  it('names an administrator whose account is gone as a deleted account', async () => {
    const byErased = { ...link, openedBy: ERASED_USER_SENTINEL };
    serveModeration({ cases: [accountCase], links: { [ACCOUNT_CASE_ID]: [byErased] } });
    renderPage();

    const detail = await showCase(/Abuse or harassment/);
    const origin = await within(detail).findByRole('list', { name: 'Opened because of a spot' });
    expect(origin).toHaveTextContent('opened by deleted account');
  });

  it('adds nothing to a case about an account that no spot led to', async () => {
    const { read } = serveModeration({ cases: [accountCase] });
    renderPage();
    const detail = await showCase(/Abuse or harassment/);

    await waitFor(() => expect(read).toEqual([ACCOUNT_CASE_ID]));
    expect(await within(detail).findByText('No reports are recorded for this case.')).toBeInTheDocument();
    expect(within(detail).queryByText('Opened because of a spot')).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: OPEN })).not.toBeInTheDocument();
  });

  it('gives a moderator neither the step nor the list, and asks for neither', async () => {
    const { read } = serveModeration({ queue: [waitingSpot], links: { [SPOT_CASE_ID]: [link] } });
    renderPage('MODERATOR');
    const detail = await showCase(/Fake photo/);

    expect(await within(detail).findByText('No reports are recorded for this case.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: OPEN })).not.toBeInTheDocument();
    expect(within(detail).queryByText('The person who shared it')).not.toBeInTheDocument();
    expect(read).toEqual([]);
  });

  it('does not offer it to the person who shared the spot', async () => {
    serveModeration({ queue: [{ ...waitingSpot, submittedByYou: true }] });
    server.use(
      http.get(`${API_BASE}/moderation/cases/:caseId/reports`, () =>
        HttpResponse.json(apiErrorBody('OWN_SPOT_DECISION', 'Own spot.'), { status: 403 }),
      ),
    );
    renderPage();
    const detail = await showCase(/Fake photo/);

    expect(await within(detail).findByText(/so you cannot resolve a case about it/)).toBeInTheDocument();
    expect(await screen.findByText(/so you cannot decide on it/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: OPEN })).not.toBeInTheDocument();
  });

  it('says why no case was opened, and keeps the keyboard where it was', async () => {
    const { sent } = serveModeration({
      answer: () => HttpResponse.json(apiErrorBody('SPOT_OWNER_UNKNOWN', 'Unknown.'), { status: 409 }),
    });
    renderPage();
    const detail = await showCase(/Fake photo/);
    const dialog = await openConfirmation(detail, 'Abuse or harassment');
    await confirmIn(dialog);

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'It is no longer known who shared this spot, so a case about the person cannot be opened.',
    );
    expect(sent).toHaveLength(1);
    expect(within(dialog).getByRole('combobox', { name: 'Reason' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(dialog).not.toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: OPEN })).toHaveFocus();
  });

  it('leaves it out while moderation-service does not know it yet', async () => {
    serveModeration();
    server.use(
      http.get(`${API_BASE}/moderation/cases/:caseId/sharer-cases`, () => new HttpResponse(null, { status: 404 })),
    );
    renderPage();
    const detail = await showCase(/Fake photo/);

    expect(await within(detail).findByText('No reports are recorded for this case.')).toBeInTheDocument();
    await waitFor(() => expect(within(detail).queryByText('Loading…')).not.toBeInTheDocument());
    expect(within(detail).queryByText('The person who shared it')).not.toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: OPEN })).not.toBeInTheDocument();
  });

  it('does not pass off a failed read as no case, and asks again', async () => {
    serveModeration({ links: { [SPOT_CASE_ID]: [link] } });
    let failing = true;
    server.use(
      http.get(`${API_BASE}/moderation/cases/:caseId/sharer-cases`, () =>
        failing ? HttpResponse.json({}, { status: 503 }) : HttpResponse.json([link]),
      ),
    );
    renderPage();
    const detail = await showCase(/Fake photo/);
    const section = (await within(detail).findByRole('heading', { name: 'The person who shared it' })).parentElement!;
    expect(await within(section).findByRole('alert')).toBeInTheDocument();

    failing = false;
    await userEvent.click(within(section).getByRole('button', { name: 'Try again' }));
    expect(await within(section).findByRole('button', { name: 'Show the case about the person' })).toBeInTheDocument();
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says it in Turkish', async () => {
    await withLocale('tr');
    serveModeration({ links: { [SPOT_CASE_ID]: [link] } });
    renderPage();
    await userEvent.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));

    expect(await screen.findByRole('heading', { name: 'Paylaşan kişi' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Kişi hakkındaki vakayı göster' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Kişi hakkında vaka aç' }));
    const dialog = screen.getByRole('dialog', { name: 'Bu yeri paylaşan kişi hakkında vaka açılsın mı?' });
    await userEvent.selectOptions(within(dialog).getByRole('combobox', { name: 'Neden' }), 'Spam');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Vakayı aç' }));
    expect(await screen.findByRole('list', { name: 'Bir yer nedeniyle açıldı' })).toBeInTheDocument();
  });
});
