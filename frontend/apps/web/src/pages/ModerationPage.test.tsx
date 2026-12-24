import {
  moderationActionsFor,
  type AuthRoleName,
  type ModerationAppeal,
  type ModerationCase,
  type SpotReviewQueueItem,
} from '@parkio/types';
import { delay, http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { RouteAccessibility } from '@/components/RouteAccessibility';
import * as toast from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { ModerationPage } from './ModerationPage';

const CASE_ID = '0b8f6c3a-0000-0000-0000-0000000000c1';

const openCase: ModerationCase = {
  id: CASE_ID,
  targetType: 'PARKING_SPOT',
  targetId: '0b8f6c3a-0000-0000-0000-0000000000c2',
  reason: 'FAKE_PHOTO',
  severity: 'HIGH',
  status: 'OPEN',
  assignedModeratorId: null,
  reportCount: 3,
  resolutionAction: null,
  resolutionNote: null,
  openedAt: '2026-06-11T09:00:00Z',
  updatedAt: '2026-06-11T09:00:00Z',
  resolvedAt: null,
};

const openAppeal: ModerationAppeal = {
  id: '0b8f6c3a-0000-0000-0000-0000000000a1',
  appealUserId: '0b8f6c3a-0000-0000-0000-0000000000a2',
  caseId: CASE_ID,
  note: 'Please reconsider.',
  status: 'OPEN',
  resolverModeratorId: null,
  resolutionNote: null,
  createdAt: '2026-06-11T09:30:00Z',
  resolvedAt: null,
};

const MINUTE_MS = 60_000;

/** Requests to the owner-only `GET /parking/my-spots/{id}`; reset by `useModerationHandlers`. */
let ownerSpotReads = 0;

/** The note of a case and the one of an appeal, told apart by the person who does not read them. */
const CASE_NOTE = /^Internal note.*the person concerned/;
const APPEAL_NOTE = /^Internal note.*the person who appealed/;

function useModerationHandlers(reviewQueue: SpotReviewQueueItem[] = []) {
  ownerSpotReads = 0;
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([openCase])),
    http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(openCase)),
    http.get(`${API_BASE}/moderation/appeals`, () => HttpResponse.json([openAppeal])),
    http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json(reviewQueue)),
    http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, ({ params }) =>
      HttpResponse.json({
        spotId: params.spotId,
        mediaId: '0b8f6c3a-0000-0000-0000-0000000000d9',
        accessUrl: `https://signed.example/${String(params.spotId)}.jpg`,
        expiresAt: new Date(Date.now() + 5 * MINUTE_MS).toISOString(),
      }),
    ),
    // The case detail also loads the targeted spot; these tests do not need it.
    http.get(`${API_BASE}/parking/spots/:spotId`, () =>
      HttpResponse.json({ code: 'SPOT_NOT_FOUND', message: 'Not found', traceId: 't' }, { status: 404 }),
    ),
    // A server without the staff report reads (before #908): 404 with no error code.
    http.get(`${API_BASE}/moderation/cases/:caseId/reports`, () => new HttpResponse(null, { status: 404 })),
    // ...and only POST /moderation/reports, so a GET there is 405.
    http.get(`${API_BASE}/moderation/reports`, () => new HttpResponse(null, { status: 405 })),
    // Nor does it know the cases about a spot's sharer (PG-18; ModerationPage.sharer.test.tsx).
    http.get(`${API_BASE}/moderation/cases/:caseId/sharer-cases`, () => new HttpResponse(null, { status: 404 })),
    // The owner-only spot read is never a staff read (E2E-WD-16): counted, and a test fails on it.
    http.get(`${API_BASE}/parking/my-spots/:spotId`, () => {
      ownerSpotReads += 1;
      return new HttpResponse(null, { status: 404 });
    }),
  );
}

/**
 * A spot in the review queue, submitted `ageMinutes` ago and publishable for another
 * `minutesLeft`. Half a minute of slack keeps the rendered minutes stable while the test runs.
 */
function waitingSpot(
  id: string,
  addressText: string,
  ageMinutes: number,
  minutesLeft: number,
): SpotReviewQueueItem {
  const now = Date.now();
  return {
    id,
    mediaId: '0b8f6c3a-0000-0000-0000-0000000000d1',
    latitude: 41.01,
    longitude: 29.02,
    addressText,
    description: null,
    manualLocationEdited: false,
    suitableVehicleTypes: ['SEDAN'],
    parkingContext: 'STREET_PARKING',
    legalStatus: 'UNCERTAIN',
    violationReasons: [],
    status: 'PENDING_REVIEW',
    createdAt: new Date(now - ageMinutes * MINUTE_MS - MINUTE_MS / 2).toISOString(),
    publishableUntil: new Date(now + minutesLeft * MINUTE_MS + MINUTE_MS / 2).toISOString(),
    submittedByYou: false,
  };
}

/** A spot in the review queue that can be published for exactly `msLeft` more. */
function spotDueIn(id: string, msLeft: number): SpotReviewQueueItem {
  return {
    ...waitingSpot(id, 'Older Street 1', 25, 0),
    publishableUntil: new Date(Date.now() + msLeft).toISOString(),
  };
}

const OLDER_SPOT_ID = '0b8f6c3a-0000-0000-0000-0000000000e1';
const NEWER_SPOT_ID = '0b8f6c3a-0000-0000-0000-0000000000e2';
const SPOT_DECISION_URL = `${API_BASE}/moderation/spot-reviews/:spotId/decision`;
const QUEUE_NOW = new Date('2026-12-03T10:00:00.000Z');

/** The case moderation-service records a queue decision on (#808). */
function spotReviewCase(spotId: string, action: 'APPROVE' | 'REJECT'): ModerationCase {
  return {
    ...openCase,
    id: '0b8f6c3a-0000-0000-0000-0000000000c9',
    targetId: spotId,
    reason: 'AI_UNCERTAIN',
    severity: 'LOW',
    status: action === 'APPROVE' ? 'REJECTED' : 'RESOLVED',
    resolutionAction: action,
    resolvedAt: new Date().toISOString(),
  };
}

/**
 * The spots listed in the review queue, in page order, once their photos are displayed: a spot
 * is published only after its photo could be seen (jsdom loads no images, so the load is fired).
 */
async function reviewQueueItems(name = 'Spots waiting for review'): Promise<HTMLElement[]> {
  const list = await screen.findByRole('list', { name });
  const items = within(list).getAllByRole('listitem');
  const photos = await waitFor(() => items.map((item) => within(item).getByRole('img')));
  photos.forEach((photo) => fireEvent.load(photo));
  return items;
}

/** The open case, now about an account. */
const userCase: ModerationCase = { ...openCase, targetType: 'USER', reason: 'ABUSE_REPORT' };

function useUserCaseHandlers() {
  useModerationHandlers();
  server.use(
    http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([userCase])),
    http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(userCase)),
  );
}

describe('ModerationPage', () => {
  it('renders the case queue with reason, severity and status', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    expect(await screen.findByText('Fake photo')).toBeInTheDocument();
    expect(screen.getAllByText('High').length).toBeGreaterThan(0);
  });

  it('opens the case detail with an assign action when a case is selected', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));

    expect(await screen.findByRole('button', { name: /Assign to me/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve case' })).toBeInTheDocument();
  });

  it('renders appeal resolve controls for an open appeal to an admin', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/moderation'],
    });

    expect(await screen.findByRole('button', { name: 'Resolve appeal' })).toBeInTheDocument();
    expect(screen.getByText('Accept')).toBeInTheDocument();
    expect(screen.getByText('Reject')).toBeInTheDocument();
  });

  // #678: moderation-service resolves appeals for ADMIN only; a moderator reads the queue.
  it('shows a moderator the appeal queue without resolve controls', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    expect(await screen.findByText('Please reconsider.')).toBeInTheDocument();
    expect(screen.getByText('Only an admin can resolve an appeal.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resolve appeal' })).not.toBeInTheDocument();
  });
});

/** The resolve action list a role gets for an open case (#678). */
async function offeredActions(roles: AuthRoleName[], caseName = /Fake photo/): Promise<string[]> {
  renderWithProviders(<ModerationPage />, { authRoles: roles, initialEntries: ['/moderation'] });
  await userEvent.setup().click(await screen.findByRole('button', { name: caseName }));
  const select = await screen.findByLabelText(/Resolve with action/);
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent ?? '')
    .filter((label) => label !== 'Select an action…');
}

describe('ModerationPage resolve actions', () => {
  it('offers a moderator only the content actions moderation-service allows them', async () => {
    useModerationHandlers();
    expect(await offeredActions(['MODERATOR'])).toEqual(['Approve', 'Reject']);
  });

  // Account actions on a spot case closed it and changed nothing; moderation-service refuses them.
  it('offers an admin only the spot decisions on a case about a spot', async () => {
    useModerationHandlers();
    expect(await offeredActions(['ADMIN'])).toEqual(['Approve', 'Reject']);
  });

  it('offers an admin the account actions on a case about an account', async () => {
    useUserCaseHandlers();
    expect(await offeredActions(['ADMIN'], /Abuse or harassment/)).toEqual([
      'Approve',
      'Reduce trust',
      'Deduct points',
      'Suspend user',
      'Restore user',
    ]);
  });

  it('offers a moderator only dismissal on a case about an account', async () => {
    useUserCaseHandlers();
    expect(await offeredActions(['MODERATOR'], /Abuse or harassment/)).toEqual(['Approve']);
  });

  // PG-11: a moderator could take the note for a message to the person it is about.
  it.each([
    [
      'en',
      /Fake photo/,
      'Internal note (optional)',
      'Kept with the decision. Only staff can read it; the person concerned sees the decision and its reason, not this note.',
      'Kept with the appeal. Only staff can read it; the person who appealed sees the result.',
    ],
    [
      'tr',
      /Sahte fotoğraf/,
      'İç not (isteğe bağlı)',
      'Kararla birlikte saklanır. Yalnızca ekip okur; ilgili kişi bu notu değil, kararı ve gerekçesini görür.',
      'İtirazla birlikte saklanır. Yalnızca ekip okur; itiraz eden kişi sonucu görür.',
    ],
  ] as const)('says at the note of a case and of an appeal who reads it (%s)', async (locale, reason, label, onCase, onAppeal) => {
    await withLocale(locale);
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await userEvent.click(await screen.findByRole('button', { name: reason }));

    expect(await screen.findByLabelText(`${label}${onCase}`)).toBeEnabled();
    expect(await screen.findByLabelText(`${label}${onAppeal}`)).toBeEnabled();
  });

  it('starts the form of another case empty', async () => {
    const otherCase: ModerationCase = {
      ...openCase,
      id: '0b8f6c3a-0000-0000-0000-0000000000c3',
      reason: 'WRONG_LOCATION',
    };
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([openCase, otherCase])),
      http.get(`${API_BASE}/moderation/cases/${otherCase.id}`, () => HttpResponse.json(otherCase)),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    await user.selectOptions(await screen.findByLabelText(/Resolve with action/), 'REJECT');
    await user.type(screen.getByLabelText(CASE_NOTE), 'Meant for the first case');
    await user.click(screen.getByRole('button', { name: /Wrong location/ }));

    expect(await screen.findByRole('heading', { name: 'Wrong location' })).toBeInTheDocument();
    expect(screen.getByLabelText(/Resolve with action/)).toHaveValue('');
    expect(screen.getByLabelText(CASE_NOTE)).toHaveValue('');
  });

  it('moves focus to the case detail when a case is selected', async () => {
    useModerationHandlers();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));

    expect(screen.getByRole('region', { name: 'Case detail' })).toHaveFocus();
  });

  it('limits a case note to what moderation-service stores, and counts it', async () => {
    useModerationHandlers();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    const note = await screen.findByLabelText(CASE_NOTE);
    expect(note).toHaveAttribute('maxLength', '1000');
    await user.type(note, 'Seen');
    expect(screen.getByText('4/1000 characters')).toBeInTheDocument();
  });

  it('says why a decision about the admin\'s own account is refused', async () => {
    await withLocale('tr');
    useUserCaseHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(apiErrorBody('OWN_CASE_DECISION', 'Own account.'), { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /kötüye kullanım/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'SUSPEND_USER');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Kullanıcıyı askıya al' }),
    );

    // The shared catalogue's text for the code, not the page's role copy.
    expect(await screen.findByText(/OWN_CASE_DECISION/)).toBeInTheDocument();
    expect(screen.queryByText('Moderatör veya yönetici rolü gerekir.')).not.toBeInTheDocument();
    expect(screen.queryByText('Bu işlem için yönetici rolü gerekir.')).not.toBeInTheDocument();
  });

  it('never offers MARK_FILLED, which moderation-service refuses for every role', async () => {
    useModerationHandlers();
    expect(await offeredActions(['SUPER_ADMIN'])).not.toContain('Mark filled');
  });

  it('offers a super admin the same actions as an admin', () => {
    expect(moderationActionsFor(['SUPER_ADMIN'])).toEqual(moderationActionsFor(['ADMIN']));
  });

  it('still shows a closed case resolved with MARK_FILLED in its history', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({
          ...openCase,
          status: 'RESOLVED',
          resolutionAction: 'MARK_FILLED',
          resolvedAt: '2026-06-11T10:00:00Z',
        }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await userEvent.setup().click(await screen.findByRole('button', { name: /Fake photo/ }));

    const detail = screen.getByRole('region', { name: 'Case detail' });
    expect(await within(detail).findByText(/Mark filled/)).toBeInTheDocument();
  });

  // #814: the spot's review ended in parking-service before a moderator decided.
  it('shows why an expired case closed without a decision, in Turkish, and offers no decision', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({
          ...openCase,
          status: 'EXPIRED',
          resolvedAt: '2026-06-11T10:00:00Z',
          expiryReason: 'STALE_BEFORE_PUBLICATION',
        }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await userEvent.setup().click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));

    expect(await screen.findByText(/Karar verilmeden kapandı/)).toHaveTextContent(
      /yayınlanamayacak kadar eskidi/,
    );
    expect(screen.queryByRole('button', { name: 'Vakayı çöz' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Bana ata' })).not.toBeInTheDocument();
  });

  it.each([
    ['tr', 'AI_REJECTED', /Sahte fotoğraf/, /otomatik kontrol bu yeri reddetti/],
    ['en', 'AI_REJECTED', /Fake photo/, /the automatic check refused this spot/],
    ['tr', 'WITHDRAWN_BY_OWNER', /Sahte fotoğraf/, /sahibi geri çekti/],
    ['en', 'WITHDRAWN_BY_OWNER', /Fake photo/, /its owner withdrew it/],
  ] as const)('says in %s why a case closed without a decision: %s', async (locale, expiryReason, row, reason) => {
    await withLocale(locale);
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({
          ...openCase,
          status: 'EXPIRED',
          resolvedAt: '2026-06-11T10:00:00Z',
          expiryReason,
        }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await userEvent.setup().click(await screen.findByRole('button', { name: row }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
  });

  // #841: the spot may have been published; it ended because its owner's account was erased.
  it.each([
    ['tr', /hesabı silindi/, /yayınlanmayacak/],
    ['en', /account was deleted/, /will not be published/],
  ] as const)(
    'explains in %s that the spot owner was erased, not that the spot was never published',
    async (locale, ownerErased, notPublished) => {
      await withLocale(locale);
      useModerationHandlers();
      server.use(
        http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
          HttpResponse.json({
            ...openCase,
            status: 'EXPIRED',
            resolvedAt: '2026-06-11T10:00:00Z',
            expiryReason: 'OWNER_ERASED',
          }),
        ),
      );
      renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

      const tr = locale === 'tr';
      await userEvent
        .setup()
        .click(await screen.findByRole('button', { name: tr ? /Sahte fotoğraf/ : /Fake photo/ }));

      const closed = await screen.findByText(tr ? /Karar verilmeden kapandı/ : /Closed without a decision/);
      expect(closed).toHaveTextContent(ownerErased);
      expect(closed).not.toHaveTextContent(notPublished);
      expect(screen.queryByRole('button', { name: tr ? 'Vakayı çöz' : 'Resolve case' })).not.toBeInTheDocument();
    },
  );

  it('says in Turkish why a late decision on an expired case is refused', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(
          apiErrorBody('CASE_EXPIRED', "Case expired: the spot's review ended in parking-service."),
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'REJECT');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));

    expect(
      await screen.findByText(
        'Bu yerin incelemesi karar verilmeden sona erdi; yer yayınlanmayacak, bu yüzden karar verilemez.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Bu vaka zaten çözüldü veya reddedildi.')).not.toBeInTheDocument();
  });

  it('keeps the moderator copy for a refused content action', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'Moderator or admin role required.'), { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'APPROVE');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));

    expect(await screen.findByText('Moderatör veya yönetici rolü gerekir.')).toBeInTheDocument();
    expect(screen.queryByText('Bu işlem için yönetici rolü gerekir.')).not.toBeInTheDocument();
  });

  // #808 owner decision: moderation-service refuses a moderator's decision on a spot they shared.
  it('says in Turkish why a case about the moderator\'s own spot cannot be resolved', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(
          apiErrorBody('OWN_SPOT_DECISION', 'A moderator cannot decide on a spot they submitted.'),
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'APPROVE');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));

    expect(
      await screen.findByText(
        'Kendi paylaştığınız yer hakkında karar veremezsiniz; kararı başka bir moderatör verir.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('Moderatör veya yönetici rolü gerekir.')).not.toBeInTheDocument();
  });

  it('closes the resolve form of a case about a spot the moderator shared, and says why in Turkish', async () => {
    await withLocale('tr');
    useModerationHandlers();
    const resolutions: unknown[] = [];
    server.use(
      // moderation-service refuses the case's reports: the spot is the moderator's own.
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () =>
        HttpResponse.json(apiErrorBody('OWN_SPOT_DECISION', 'Own spot.'), { status: 403 }),
      ),
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, async ({ request }) => {
        resolutions.push(await request.json());
        return HttpResponse.json({ ...openCase, status: 'RESOLVED' });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));

    const reason =
      'Bu yeri siz paylaştınız. Kendi yeriniz hakkındaki bir vakayı çözemezsiniz; kararı başka bir moderatör verir.';
    expect(await screen.findByText(reason)).toBeInTheDocument();
    const resolve = screen.getByRole('button', { name: 'Vakayı çöz' });
    expect(resolve).toBeDisabled();
    expect(resolve).toHaveAccessibleDescription(reason);
    const action = screen.getByLabelText(/Eylemle çöz/);
    expect(action).toBeDisabled();
    expect(action).toHaveAccessibleDescription(reason);
    expect(screen.getByLabelText(/^İç not.*ilgili kişi/)).toBeDisabled();
    // Taking the case would only hold it away from the moderators who may decide it.
    expect(screen.getByRole('button', { name: 'Bana ata' })).toBeDisabled();

    // Even a submitted form sends nothing.
    fireEvent.change(action, { target: { value: 'APPROVE' } });
    fireEvent.submit(resolve.closest('form')!);
    await new Promise((resolveTick) => setTimeout(resolveTick, 50));
    expect(resolutions).toHaveLength(0);
  });

  it('shows a refused appeal resolution as needing the admin role, in Turkish', async () => {
    await withLocale('tr');
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/appeals/${openAppeal.id}/resolve`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'Admin role required.'), { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByLabelText('Kabul et'));
    await user.click(screen.getByRole('button', { name: 'İtirazı çöz' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'İtirazı kabul et' }));

    expect(await screen.findByText('Bu işlem için yönetici rolü gerekir.')).toBeInTheDocument();
    expect(screen.queryByText(/Admin role required/)).not.toBeInTheDocument();
  });

  it('shows a refused admin action as needing the admin role, in Turkish', async () => {
    await withLocale('tr');
    useUserCaseHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(
          {
            code: 'FORBIDDEN',
            message: 'Admin role required to suspend, restore, or apply trust/score penalties.',
            traceId: 'trace-forbidden',
            timestamp: '2026-06-11T10:00:00Z',
          },
          { status: 403 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /kötüye kullanım/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'SUSPEND_USER');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));
    await user.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Kullanıcıyı askıya al' }),
    );

    expect(await screen.findByText('Bu işlem için yönetici rolü gerekir.')).toBeInTheDocument();
    expect(screen.queryByText(/Admin role required/)).not.toBeInTheDocument();
  });
});

// #808: spots the AI check could not decide on wait here for a moderator.
describe('ModerationPage spot review queue', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('lists the spots in review oldest first, with their age and the time left to publish', async () => {
    useModerationHandlers([
      waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5),
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 10, 20),
    ]);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [older, newer] = await reviewQueueItems();
    expect(within(older).getByText('Older Street 1')).toBeInTheDocument();
    expect(within(older).getByText(/Submitted 25m ago/)).toBeInTheDocument();
    expect(within(older).getByText(/5m left/)).toBeInTheDocument();
    expect(within(newer).getByText('Newer Street 2')).toBeInTheDocument();
    expect(within(newer).getByText(/Submitted 10m ago/)).toBeInTheDocument();
    expect(within(newer).getByText(/20m left/)).toBeInTheDocument();
    // The moderator sees the submitted photo, through parking-service's moderator access.
    expect(
      await within(older).findByRole('img', { name: 'Photo of the spot waiting for review' }),
    ).toHaveAttribute('src', `https://signed.example/${OLDER_SPOT_ID}.jpg`);
  });

  it('publishes a spot with an internal note and takes it off the queue', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let decision: unknown;
    server.use(
      http.post(`${API_BASE}/moderation/spot-reviews/:spotId/decision`, async ({ request, params }) => {
        decision = { spotId: params.spotId, body: await request.json() };
        return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'APPROVE'));
      }),
    );
    const showSuccess = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.type(within(item).getByLabelText(/Internal note/), 'Sign is readable');
    await user.click(within(item).getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
    expect(decision).toEqual({
      spotId: OLDER_SPOT_ID,
      body: { decision: 'APPROVE', note: 'Sign is readable' },
    });
    // parking-service publishes the spot only if it can still be published when the approval
    // arrives, so the message promises nothing.
    expect(showSuccess).toHaveBeenCalledWith(
      'Approval recorded. Parkio publishes the spot if its time to publish has not run out.',
    );
  });

  it('warns that an approval recorded after the time to publish does not publish the spot', async () => {
    const spot = waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5);
    useModerationHandlers([spot]);
    // This page's clock was behind: moderation-service recorded the approval at the deadline.
    server.use(
      http.post(SPOT_DECISION_URL, () =>
        HttpResponse.json({ ...spotReviewCase(OLDER_SPOT_ID, 'APPROVE'), resolvedAt: spot.publishableUntil }),
      ),
    );
    const showSuccess = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    const showWarning = vi.spyOn(toast, 'showWarning').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
    expect(showWarning).toHaveBeenCalledWith(
      'Approval recorded after the time to publish ran out: the spot will not be published.',
    );
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it('says less than a minute is left, and still offers a decision, in the last minute', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(QUEUE_NOW);
    useModerationHandlers([spotDueIn(OLDER_SPOT_ID, 45_000)]);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    expect(within(item).getByText(/less than a minute left/)).toBeInTheDocument();
    expect(within(item).queryByText(/Expired/)).not.toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeEnabled();
  });

  it('closes the decision when the time to publish runs out', async () => {
    // Only Date is faked: the row's own timer runs in real time and reads the faked clock.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(QUEUE_NOW);
    useModerationHandlers([spotDueIn(OLDER_SPOT_ID, 45_000)]);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    const publish = within(item).getByRole('button', { name: 'Publish' });
    expect(publish).toBeEnabled();

    // In its last two minutes the row reads the clock every second, not with the 30-second refresh.
    vi.setSystemTime(QUEUE_NOW.getTime() + 45_000);
    await waitFor(() => expect(publish).toBeDisabled(), { timeout: 2_500 });
    expect(within(item).getByRole('button', { name: 'Reject' })).toBeDisabled();
    expect(within(item).getByText(/Too late to publish/)).toBeInTheDocument();
  });

  it('checks the time again when a decision is clicked', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(QUEUE_NOW);
    useModerationHandlers([spotDueIn(OLDER_SPOT_ID, 10 * MINUTE_MS)]);
    let decisions = 0;
    server.use(
      http.post(SPOT_DECISION_URL, () => {
        decisions += 1;
        return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'APPROVE'));
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    // The time runs out before the row's next 30-second tick, for example in a background tab.
    vi.setSystemTime(QUEUE_NOW.getTime() + 10 * MINUTE_MS);
    await user.click(within(item).getByRole('button', { name: 'Publish' }));

    expect(await within(item).findByText(/Too late to publish/)).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(decisions).toBe(0);
  });

  // The server names the time left by its own clock: the computer's clock decides nothing.
  describe('with the time left named by the server', () => {
    let monotonicOffset = 0;

    /** Moves `performance.now()`, the clock the countdown runs on, without touching `Date`. */
    function useMonotonicClock() {
      monotonicOffset = 0;
      const real = performance.now.bind(performance);
      vi.spyOn(performance, 'now').mockImplementation(() => real() + monotonicOffset);
    }

    function timedSpot(reviewSecondsLeft: number, approvalTooLate = false): SpotReviewQueueItem {
      return { ...spotDueIn(OLDER_SPOT_ID, reviewSecondsLeft * 1000), approvalTooLate, reviewSecondsLeft };
    }

    it.each([
      ['an hour fast', 60 * MINUTE_MS],
      ['an hour slow', -60 * MINUTE_MS],
    ])('shows the time left and offers a decision on a computer whose clock is %s', async (_, skew) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(QUEUE_NOW);
      useModerationHandlers([timedSpot(10 * 60 + 30)]);
      vi.setSystemTime(QUEUE_NOW.getTime() + skew);
      renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

      const [item] = await reviewQueueItems();
      expect(within(item).getByText(/Can be published until .*10m left/)).toBeInTheDocument();
      expect(within(item).getByRole('button', { name: 'Publish' })).toBeEnabled();
    });

    it('closes a row the server calls too late, although the clock here says there is time', async () => {
      useModerationHandlers([
        { ...waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5), approvalTooLate: true, reviewSecondsLeft: 0 },
      ]);
      renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

      const [item] = await reviewQueueItems();
      expect(within(item).getByText(/Too late to publish/)).toBeInTheDocument();
      expect(within(item).getByRole('button', { name: 'Publish' })).toBeDisabled();
      expect(within(item).getByRole('button', { name: 'Reject' })).toBeDisabled();
    });

    it('counts down from the answer on, and closes the row when the time is up', async () => {
      useMonotonicClock();
      useModerationHandlers([timedSpot(45)]);
      renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

      const [item] = await reviewQueueItems();
      const publish = within(item).getByRole('button', { name: 'Publish' });
      expect(within(item).getByText(/less than a minute left/)).toBeInTheDocument();
      expect(publish).toBeEnabled();

      monotonicOffset = 45_000;
      await waitFor(() => expect(publish).toBeDisabled(), { timeout: 2_500 });
      expect(within(item).getByText(/Too late to publish/)).toBeInTheDocument();
    });

    it('checks the time again when a decision is clicked', async () => {
      useMonotonicClock();
      useModerationHandlers([timedSpot(10 * 60)]);
      let decisions = 0;
      server.use(
        http.post(SPOT_DECISION_URL, () => {
          decisions += 1;
          return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'APPROVE'));
        }),
      );
      const user = userEvent.setup();
      renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

      const [item] = await reviewQueueItems();
      monotonicOffset = 10 * MINUTE_MS;
      await user.click(within(item).getByRole('button', { name: 'Publish' }));

      expect(await within(item).findByText(/Too late to publish/)).toBeInTheDocument();
      expect(decisions).toBe(0);
    });
  });

  it('sends one decision for two quick clicks', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let decisions = 0;
    server.use(
      http.post(SPOT_DECISION_URL, async () => {
        decisions += 1;
        await delay(50);
        return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'APPROVE'));
      }),
    );
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    const publish = within(item).getByRole('button', { name: 'Publish' });
    // Both clicks land before React renders the pending request.
    fireEvent.click(publish);
    fireEvent.click(publish);

    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
    expect(decisions).toBe(1);
  });

  it('keeps the list and the typed note when a refresh fails', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    server.use(
      http.post(SPOT_DECISION_URL, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Unexpected error.'), { status: 500 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.type(within(item).getByLabelText(/Internal note/), 'Sign is readable');
    // The failed decision refreshes the queue, and that refresh fails too.
    server.use(
      http.get(`${API_BASE}/parking/review-queue`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Try again later.'), { status: 503 }),
      ),
    );
    await user.click(within(item).getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText(/Could not refresh the list/)).toBeInTheDocument();
    const [kept] = await reviewQueueItems();
    expect(within(kept).getByText('Older Street 1')).toBeInTheDocument();
    expect(within(kept).getByLabelText(/Internal note/)).toHaveValue('Sign is readable');
  });

  it('shows why the queue could not be loaded', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/parking/review-queue`, () =>
        HttpResponse.json(apiErrorBody('FORBIDDEN', 'Moderator or admin role required.'), { status: 403 }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    expect(await screen.findByText('Moderator or admin role required.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Spots waiting for review' })).not.toBeInTheDocument();
    expect(screen.queryByText('No spots waiting')).not.toBeInTheDocument();
  });

  it('rejects a spot without a note', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let body: unknown;
    server.use(
      http.post(`${API_BASE}/moderation/spot-reviews/:spotId/decision`, async ({ request }) => {
        body = await request.json();
        return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'REJECT'));
      }),
    );
    const showSuccess = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Reject' }));

    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
    expect(body).toEqual({ decision: 'REJECT', note: null });
    expect(showSuccess).toHaveBeenCalledWith('Rejection recorded.');
  });

  it('tells the moderator when the spot was already decided, in Turkish', async () => {
    await withLocale('tr');
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    server.use(
      http.post(`${API_BASE}/moderation/spot-reviews/:spotId/decision`, () =>
        HttpResponse.json(
          apiErrorBody('INVALID_CASE_STATE', 'This spot already has a moderation decision.'),
          { status: 409 },
        ),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems('İnceleme bekleyen yerler');
    await user.click(within(item).getByRole('button', { name: 'Yayınla' }));

    expect(
      await screen.findByText(
        'Bu yer için başka bir yetkili zaten karar verdi; sizin kararınız ve notunuz kaydedilmedi.',
      ),
    ).toBeInTheDocument();
  });

  // Two staff members on one spot: the refetch drops the spot, but the second one must see why.
  it('keeps a spot someone else decided, with the refusal and the note, until it is removed', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    server.use(
      http.post(SPOT_DECISION_URL, () => {
        // By now the spot is no longer waiting.
        server.use(http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json([])));
        return HttpResponse.json(
          apiErrorBody('INVALID_CASE_STATE', 'This spot already has a moderation decision.'),
          { status: 409 },
        );
      }),
    );
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/moderation'],
    });

    const [item] = await reviewQueueItems();
    await user.type(within(item).getByLabelText(/Internal note/), 'Blocks the ramp');
    await user.click(within(item).getByRole('button', { name: 'Reject' }));

    expect(await within(item).findByRole('alert')).toHaveTextContent(
      'Someone else already decided this spot; your decision and note were not saved.',
    );
    expect(showError).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(queryClient.getQueryData(['moderation', 'spot-review-queue'])).toMatchObject({ items: [] }),
    );
    const [kept] = await reviewQueueItems();
    expect(within(kept).getByLabelText(/Internal note/)).toHaveValue('Blocks the ramp');
    expect(within(kept).getByRole('button', { name: 'Reject' })).toBeDisabled();

    await user.click(within(kept).getByRole('button', { name: 'Remove from list' }));
    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
  });

  it('tells a moderator who has left the page that someone else decided the spot', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    const requests: (() => void)[] = [];
    server.use(
      http.post(SPOT_DECISION_URL, async () => {
        await new Promise<void>((resolve) => requests.push(resolve));
        return HttpResponse.json(
          apiErrorBody('INVALID_CASE_STATE', 'This spot already has a moderation decision.'),
          { status: 409 },
        );
      }),
    );
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(requests).toHaveLength(1));
    unmount();
    requests[0]!();

    await waitFor(() =>
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        'Older Street 1: Someone else already decided this spot; your decision and note were not saved.',
      ),
    );
  });

  it('does not publish a spot whose photo could not be loaded, and loads it again on request', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let photoAvailable = false;
    server.use(
      http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, ({ params }) =>
        photoAvailable
          ? HttpResponse.json({
              spotId: params.spotId,
              mediaId: '0b8f6c3a-0000-0000-0000-0000000000d9',
              accessUrl: `https://signed.example/${String(params.spotId)}.jpg`,
              expiresAt: new Date(Date.now() + 5 * MINUTE_MS).toISOString(),
            })
          : HttpResponse.json(apiErrorBody('NOT_FOUND', 'Gone.'), { status: 404 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const list = await screen.findByRole('list', { name: 'Spots waiting for review' });
    const [item] = within(list).getAllByRole('listitem');
    expect(await within(item).findByText('Photo unavailable')).toBeInTheDocument();
    const publish = within(item).getByRole('button', { name: 'Publish' });
    expect(publish).toBeDisabled();
    expect(publish).toHaveAccessibleDescription(
      'A spot cannot be published unseen. You can still reject it.',
    );
    expect(within(item).getByRole('button', { name: 'Reject' })).toBeEnabled();

    photoAvailable = true;
    await user.click(within(item).getByRole('button', { name: 'Load the photo again' }));
    const photo = await within(item).findByRole('img');
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeDisabled();
    fireEvent.load(photo);
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeEnabled();
  });

  it('publishes a spot only while its photo is displayed', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const list = await screen.findByRole('list', { name: 'Spots waiting for review' });
    const [item] = within(list).getAllByRole('listitem');
    const photo = await within(item).findByRole('img');
    // The signed link arrived, the image has not loaded yet.
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(within(item).getByRole('button', { name: 'Reject' })).toBeEnabled();

    fireEvent.load(photo);
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeEnabled();

    fireEvent.error(photo);
    expect(await within(item).findByText('Photo unavailable')).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeDisabled();
  });

  it('shows the reason of another refusal instead of saying someone else decided', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    server.use(
      http.post(SPOT_DECISION_URL, () =>
        HttpResponse.json(apiErrorBody('CONFLICT', 'Conflict.'), { status: 409 }),
      ),
    );
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Reject' }));

    expect(await within(item).findByText(/Code: CONFLICT|CONFLICT/)).toBeInTheDocument();
    expect(within(item).queryByText(/Someone else already decided/)).not.toBeInTheDocument();
    expect(within(item).queryByRole('button', { name: 'Remove from list' })).not.toBeInTheDocument();
    expect(showError).not.toHaveBeenCalled();
  });

  it('offers no decision once a spot can no longer be published', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 31, -2)]);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    expect(within(item).getByText(/Too late to publish/)).toBeInTheDocument();
    expect(within(item).getByRole('button', { name: 'Publish' })).toBeDisabled();
    expect(within(item).getByRole('button', { name: 'Reject' })).toBeDisabled();
  });

  it('shows an empty queue as clear', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
  });

  it('names the case a queue decision was recorded on', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () =>
        HttpResponse.json([spotReviewCase(OLDER_SPOT_ID, 'APPROVE')]),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    expect(await screen.findByText('AI could not decide')).toBeInTheDocument();
  });

  // Owner decision for #808: a moderator may not decide on a spot they shared.
  it('does not let a moderator decide on a spot they shared, and says why in Turkish', async () => {
    await withLocale('tr');
    useModerationHandlers([
      { ...waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5), submittedByYou: true },
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 10, 20),
    ]);
    let decisions = 0;
    server.use(
      http.post(SPOT_DECISION_URL, () => {
        decisions += 1;
        return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'APPROVE'));
      }),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [own, other] = await reviewQueueItems('İnceleme bekleyen yerler');
    const reason =
      'Bu yeri siz paylaştınız. Kendi yeriniz hakkında karar veremezsiniz; kararı başka bir moderatör verir.';
    expect(within(own).getByText(reason)).toBeInTheDocument();
    const publish = within(own).getByRole('button', { name: 'Yayınla' });
    const reject = within(own).getByRole('button', { name: 'Reddet' });
    expect(publish).toBeDisabled();
    expect(reject).toBeDisabled();
    expect(publish).toHaveAccessibleDescription(reason);
    expect(within(own).getByLabelText(/İç not/)).toBeDisabled();
    fireEvent.click(publish);
    fireEvent.click(reject);

    // Another moderator's spot is decided as before.
    expect(within(other).getByRole('button', { name: 'Yayınla' })).toBeEnabled();
    expect(within(other).queryByText(reason)).not.toBeInTheDocument();
    expect(decisions).toBe(0);
  });

  it('shows why moderation-service refused a decision on the moderator\'s own spot', async () => {
    // A queue loaded before the spot's owner could be told apart: the server still refuses.
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    server.use(
      http.post(SPOT_DECISION_URL, () =>
        HttpResponse.json(
          apiErrorBody('OWN_SPOT_DECISION', 'A moderator cannot decide on a spot they submitted.'),
          { status: 403 },
        ),
      ),
    );
    const showSuccess = vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Publish' }));

    expect(
      await within(item).findByText('You cannot decide on a spot you shared; another moderator decides.'),
    ).toBeInTheDocument();
    expect(within(item).queryByText('Moderator or admin role required.')).not.toBeInTheDocument();
    expect(showSuccess).not.toHaveBeenCalled();
  });
});

const SIGNED_IN_USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';
const REPORTER_ID = '0b8f6c3a-0000-0000-0000-0000000000b1';

function staffReport(overrides: Record<string, unknown> = {}) {
  return {
    id: '0b8f6c3a-0000-0000-0000-0000000000b9',
    reporterUserId: REPORTER_ID,
    targetType: 'PARKING_SPOT',
    targetId: openCase.targetId,
    reason: 'FAKE_PHOTO',
    description: 'The photo shows a different street.',
    caseId: CASE_ID,
    createdAt: '2026-06-11T08:59:00Z',
    ...overrides,
  };
}

async function openFirstCase(roles: AuthRoleName[]) {
  renderWithProviders(<ModerationPage />, { authRoles: roles, initialEntries: ['/moderation'] });
  await userEvent.setup().click(await screen.findByRole('button', { name: /Fake photo/ }));
  return screen.getByRole('region', { name: 'Case detail' });
}

describe('ModerationPage case reports (E2E-WD-09, -10)', () => {
  it('shows the reports behind a case, with the reporter linked for an admin', async () => {
    useModerationHandlers();
    let query = '';
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, ({ request }) => {
        query = new URL(request.url).search;
        return HttpResponse.json([
          // A newer server may add fields; an erased reporter's report has no text.
          staffReport({ futureField: { nested: true } }),
          staffReport({
            id: '0b8f6c3a-0000-0000-0000-0000000000ba',
            reporterUserId: SIGNED_IN_USER_ID,
            reason: 'WRONG_LOCATION',
            description: null,
          }),
          { reason: 'SPAM_BEHAVIOR' },
        ]);
      }),
    );

    const detail = await openFirstCase(['ADMIN']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });

    // No paging parameters: the server's default (200) holds every report of a normal case.
    expect(query).toBe('');
    expect(within(section).getByText('The photo shows a different street.')).toBeInTheDocument();
    expect(within(section).getByText('Wrong location')).toBeInTheDocument();
    expect(within(section).getByText(/No text/)).toBeInTheDocument();
    expect(within(section).getByRole('link', { name: 'Open account 0b8f6c3a…' })).toHaveAttribute(
      'href',
      `/admin/users/${REPORTER_ID}`,
    );
    expect(within(section).getByText('you')).toBeInTheDocument();
    // The entry without an id is left out.
    expect(within(section).getAllByRole('listitem')).toHaveLength(2);
    expect(ownerSpotReads).toBe(0);
  });

  it('shows a moderator the reporter as a short id without a link', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () => HttpResponse.json([staffReport()])),
    );

    const detail = await openFirstCase(['MODERATOR']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });

    expect(within(section).getByText('0b8f6c3a…')).toHaveAttribute('title', REPORTER_ID);
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
  });

  it('leaves the section and the card out against a server without the reports reads', async () => {
    useModerationHandlers();

    const detail = await openFirstCase(['MODERATOR']);

    expect(await within(detail).findByRole('button', { name: 'Resolve case' })).toBeEnabled();
    await new Promise((tick) => setTimeout(tick, 50));
    expect(within(detail).queryByText('Reports behind this case')).not.toBeInTheDocument();
    expect(screen.queryByText('Reports without a case')).not.toBeInTheDocument();
    expect(ownerSpotReads).toBe(0);
  });

  it('shows an outage of the reports read with a retry, not as a missing feature', async () => {
    useModerationHandlers();
    let calls = 0;
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Unexpected.'), { status: 500 })
          : HttpResponse.json([staffReport()]);
      }),
      http.get(`${API_BASE}/moderation/reports`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Unexpected.'), { status: 500 }),
      ),
    );

    const detail = await openFirstCase(['MODERATOR']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });
    expect(await within(section).findByText(/INTERNAL_ERROR/)).toBeInTheDocument();
    const card = screen.getByText('Reports without a case').closest('section, div')!;
    expect(await within(card as HTMLElement).findByRole('button', { name: 'Try again' })).toBeInTheDocument();
    await userEvent.setup().click(within(section).getByRole('button', { name: 'Try again' }));

    expect(await within(section).findByText('The photo shows a different street.')).toBeInTheDocument();
  });

  it('names an erased reporter instead of linking the stand-in id', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () =>
        HttpResponse.json([staffReport({ reporterUserId: '00000000-0000-4000-8000-000000000001', description: null })]),
      ),
    );

    const detail = await openFirstCase(['ADMIN']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });

    expect(await within(section).findByText('deleted account')).toBeInTheDocument();
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
    expect(within(section).getByText(/account was erased/)).toBeInTheDocument();
  });

  it('says why the reports could not be read when the case is unknown', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () =>
        HttpResponse.json(apiErrorBody('CASE_NOT_FOUND', 'Case not found.'), { status: 404 }),
      ),
    );

    const detail = await openFirstCase(['MODERATOR']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });

    expect(await within(section).findByText(/CASE_NOT_FOUND/)).toBeInTheDocument();
  });

  it('says that a case about the caller\'s own account is not theirs to decide', async () => {
    useUserCaseHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () =>
        HttpResponse.json(apiErrorBody('OWN_CASE_DECISION', 'Own account.'), { status: 403 }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });
    await userEvent.setup().click(await screen.findByRole('button', { name: /abuse/i }));
    const detail = screen.getByRole('region', { name: 'Case detail' });

    expect(await within(detail).findByText(/about your own account/)).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Resolve case' })).toBeDisabled();
    expect(within(detail).queryByText('Reports behind this case')).not.toBeInTheDocument();
    expect(within(detail).queryByText(/OWN_CASE_DECISION/)).not.toBeInTheDocument();
  });

  it('offers a retry when the owner check could not be made', async () => {
    useModerationHandlers();
    let calls = 0;
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, () => {
        calls += 1;
        return calls === 1
          ? HttpResponse.json(apiErrorBody('PARKING_UNAVAILABLE', 'Try later.'), { status: 503 })
          : HttpResponse.json([staffReport()]);
      }),
    );

    const detail = await openFirstCase(['MODERATOR']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });
    await userEvent.setup().click(await within(section).findByRole('button', { name: 'Try again' }));

    expect(await within(section).findByText('The photo shows a different street.')).toBeInTheDocument();
  });

  it('asks for older reports of a case while a full page comes back', async () => {
    useModerationHandlers();
    const queries: string[] = [];
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, ({ request }) => {
        const search = new URL(request.url).search;
        queries.push(search);
        return HttpResponse.json(
          search === ''
            ? Array.from({ length: 200 }, (_, index) =>
                staffReport({ id: `0b8f6c3a-0000-0000-0001-${String(index).padStart(12, '0')}` }),
              )
            : [staffReport({ id: 'oldest', description: 'First report' })],
        );
      }),
    );

    const detail = await openFirstCase(['MODERATOR']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });
    await userEvent.setup().click(await within(section).findByRole('button', { name: 'Older' }));

    expect(await within(section).findByText('First report')).toBeInTheDocument();
    // The button is gone (last page): the keyboard stays on the first new report.
    await waitFor(() => expect(within(section).getByText('First report').closest('li')).toHaveFocus());
    expect(queries).toEqual(['', '?page=1&size=200']);
    expect(within(section).queryByRole('button', { name: 'Older' })).not.toBeInTheDocument();
  });

  it('closes the resolve form once a decision is refused as being about the moderator\'s own spot', async () => {
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(apiErrorBody('OWN_SPOT_DECISION', 'Own spot.'), { status: 403 }),
      ),
    );
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);

    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'APPROVE');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    await waitFor(() => expect(within(detail).getByRole('button', { name: 'Resolve case' })).toBeDisabled());
    expect(within(detail).getByRole('button', { name: /Assign to me/ })).toBeDisabled();
  });

  it('puts the keyboard on the retry when an older page fails', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}/reports`, ({ request }) =>
        new URL(request.url).search === ''
          ? HttpResponse.json(
              Array.from({ length: 200 }, (_, index) =>
                staffReport({ id: `0b8f6c3a-0000-0000-0002-${String(index).padStart(12, '0')}` }),
              ),
            )
          : HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Unexpected.'), { status: 500 }),
      ),
      http.get(`${API_BASE}/moderation/reports`, ({ request }) =>
        new URL(request.url).searchParams.get('page') === '0'
          ? HttpResponse.json(
              Array.from({ length: 50 }, (_, index) =>
                staffReport({ id: `0b8f6c3a-0000-0000-0003-${String(index).padStart(12, '0')}`, caseId: null }),
              ),
            )
          : HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Unexpected.'), { status: 500 }),
      ),
    );
    const user = userEvent.setup();

    const detail = await openFirstCase(['MODERATOR']);
    const section = await within(detail).findByRole('region', { name: 'Reports behind this case' });
    await user.click(await within(section).findByRole('button', { name: 'Older' }));
    await waitFor(() => expect(within(section).getByRole('button', { name: 'Try again' })).toHaveFocus());

    const card = screen.getByText('Reports without a case').closest('section, div') as HTMLElement;
    await user.click(await within(card).findByRole('button', { name: /Older/ }));
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Try again' })).toHaveFocus());
  });

  it('lists the reports without a case and pages through them', async () => {
    useModerationHandlers();
    const queries: string[] = [];
    server.use(
      http.get(`${API_BASE}/moderation/reports`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        queries.push(params.toString());
        const page = Number(params.get('page'));
        return HttpResponse.json(
          page === 0
            ? Array.from({ length: 50 }, (_, index) =>
                staffReport({ id: `0b8f6c3a-0000-0000-0000-${String(index).padStart(12, '0')}`, caseId: null }),
              )
            : [
                staffReport({ id: 'older-one', description: 'Oldest report', caseId: null }),
                // Owner not yet known to moderation: reporter and text are withheld (#908).
                staffReport({ id: 'withheld', reporterUserId: null, description: null, caseId: null }),
              ],
        );
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    expect(await screen.findByText('Reports without a case')).toBeInTheDocument();
    expect(queries[0]).toBe('withoutCase=true&page=0&size=50');
    await user.click(await screen.findByRole('button', { name: /Older/ }));

    expect(await screen.findByText('Oldest report')).toBeInTheDocument();
    expect(screen.getByText(/might be yours/)).toBeInTheDocument();
    // "Older" is disabled on the last page: the keyboard moves to the page's first report.
    await waitFor(() => expect(screen.getByText('Oldest report').closest('li')).toHaveFocus());
    expect(queries).toContain('withoutCase=true&page=1&size=50');
    expect(screen.getByRole('button', { name: /Older/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Newer/ })).toBeEnabled();
  });
});

describe('ModerationPage people and outcomes (E2E-WD-15, -26, -27)', () => {
  it('names the caller as the assigned moderator and offers no second assignment', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({ ...openCase, status: 'IN_REVIEW', assignedModeratorId: SIGNED_IN_USER_ID }),
      ),
    );

    const detail = await openFirstCase(['MODERATOR']);

    expect(await within(detail).findByText('you')).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: 'Resolve case' })).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: /Assign to me/ })).not.toBeInTheDocument();
  });

  it('shows another assigned moderator as a short id linked for an admin', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({ ...openCase, status: 'IN_REVIEW', assignedModeratorId: REPORTER_ID }),
      ),
    );

    const detail = await openFirstCase(['ADMIN']);

    expect(await within(detail).findByRole('link', { name: 'Open account 0b8f6c3a…' })).toBeInTheDocument();
    expect(within(detail).getByRole('button', { name: /Assign to me/ })).toBeInTheDocument();
  });

  it('says that a penalty amount is not known to the panel', async () => {
    useUserCaseHandlers();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /abuse/i }));

    await user.selectOptions(await screen.findByLabelText(/Resolve with action/), 'DEDUCT_POINTS');

    expect(screen.getByText(/penalty rules/)).toBeInTheDocument();
  });

  it('shows the appealed decision, links the appellant and opens the case', async () => {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () =>
        HttpResponse.json({
          ...userCase,
          status: 'RESOLVED',
          resolutionAction: 'SUSPEND_USER',
          resolvedAt: '2026-06-11T09:10:00Z',
        }),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(
      await screen.findByText(/Appealed decision: Suspend user \(case opened for: .*abuse/i),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open account 0b8f6c3a…' })).toHaveAttribute(
      'href',
      `/admin/users/${openAppeal.appealUserId}`,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: '0b8f6c3a…' }));

    expect(screen.getByRole('region', { name: 'Case detail' })).toHaveFocus();
  });
});

// moderation-service refuses to move a case another moderator holds unless the request says so.
describe('ModerationPage taking over a case', () => {
  /** The query string of every assignment request, in order, and the case as the server has it now. */
  function useAssignHandlers(held: ModerationCase | null, answer?: () => Response) {
    const served = { assigns: [] as string[], now: held ?? openCase };
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(served.now)),
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/assign`, ({ request }) => {
        served.assigns.push(new URL(request.url).search);
        if (answer) {
          // Someone else got there first: the case now shows that moderator.
          served.now = { ...openCase, status: 'IN_REVIEW', assignedModeratorId: REPORTER_ID };
          return answer();
        }
        served.now = { ...served.now, status: 'IN_REVIEW', assignedModeratorId: SIGNED_IN_USER_ID };
        return HttpResponse.json(served.now);
      }),
    );
    return served;
  }

  const heldByOther: ModerationCase = { ...openCase, status: 'IN_REVIEW', assignedModeratorId: REPORTER_ID };
  // The page shows a moderator by the first eight characters of the id: these differ from REPORTER_ID's.
  const NEXT_HOLDER_ID = '7e57ab1e-0000-4000-8000-0000000000b7';
  const releasedText =
    'This case is no longer assigned to anyone. It now shows as it is; assign it to yourself if you still want it.';

  it('assigns an unassigned case at once, without taking anything over', async () => {
    const served = useAssignHandlers(null);
    const detail = await openFirstCase(['MODERATOR']);

    await userEvent.setup().click(await within(detail).findByRole('button', { name: /Assign to me/ }));

    await waitFor(() => expect(served.assigns).toEqual(['']));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks before taking a case another moderator holds, and takes it over once confirmed', async () => {
    const served = useAssignHandlers(heldByOther);
    const detail = await openFirstCase(['MODERATOR']);
    const user = userEvent.setup();

    await user.click(await within(detail).findByRole('button', { name: /Assign to me/ }));

    const dialog = await screen.findByRole('dialog', { name: 'Take over this case?' });
    expect(dialog).toHaveTextContent(
      'This case is assigned to another moderator (0b8f6c3a…). If you take it over, it is assigned to you.',
    );
    expect(served.assigns).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Take over' }));

    await waitFor(() => expect(served.assigns).toEqual(['?takeOver=true']));
    expect(await within(detail).findByText('you')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('sends nothing when the take-over is cancelled', async () => {
    const served = useAssignHandlers(heldByOther);
    const detail = await openFirstCase(['ADMIN']);
    const user = userEvent.setup();

    await user.click(await within(detail).findByRole('button', { name: /Assign to me/ }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await new Promise((settle) => setTimeout(settle, 50));
    expect(served.assigns).toEqual([]);
  });

  // The case shown can be up to 30 s old: the prompt reads who holds it before it asks.
  it('says the case changed hands instead of asking, and then names the moderator who holds it now', async () => {
    const served = useAssignHandlers(heldByOther);
    const detail = await openFirstCase(['MODERATOR']);
    const user = userEvent.setup();
    const assign = await within(detail).findByRole('button', { name: /Assign to me/ });

    served.now = { ...heldByOther, assignedModeratorId: NEXT_HOLDER_ID };
    await user.click(assign);

    expect(
      await within(detail).findByText(
        'This case has meanwhile been assigned to another moderator (7e57ab1e…). It now shows as it is; try again if you still want it.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(within(detail).getByRole('button', { name: /Assign to me/ }));
    expect(await screen.findByRole('dialog', { name: 'Take over this case?' })).toHaveTextContent(
      'This case is assigned to another moderator (7e57ab1e…).',
    );
    expect(within(detail).queryByText(/has meanwhile been assigned/)).not.toBeInTheDocument();
    expect(served.assigns).toEqual([]);
  });

  it('says the case is no longer held instead of asking, and then assigns it at once', async () => {
    const served = useAssignHandlers(heldByOther);
    const detail = await openFirstCase(['MODERATOR']);
    const user = userEvent.setup();
    const assign = await within(detail).findByRole('button', { name: /Assign to me/ });

    served.now = { ...heldByOther, assignedModeratorId: null };
    await user.click(assign);

    expect(await within(detail).findByText(releasedText)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(served.assigns).toEqual([]);

    await user.click(within(detail).getByRole('button', { name: /Assign to me/ }));
    await waitFor(() => expect(served.assigns).toEqual(['']));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the prompt for good when the case moves on while it is open', async () => {
    const served = useAssignHandlers(heldByOther);
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/moderation'],
    });
    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    const detail = screen.getByRole('region', { name: 'Case detail' });
    await user.click(await within(detail).findByRole('button', { name: /Assign to me/ }));
    await screen.findByRole('dialog', { name: 'Take over this case?' });

    // The moderator who held it lets it go: the prompt closes and says why.
    served.now = { ...heldByOther, assignedModeratorId: null };
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(await within(detail).findByText(releasedText)).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Another moderator takes it later: the prompt does not come back by itself.
    served.now = { ...heldByOther, assignedModeratorId: NEXT_HOLDER_ID };
    await act(async () => {
      await queryClient.refetchQueries();
    });
    expect(await within(detail).findByRole('link', { name: 'Open account 7e57ab1e…' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(detail).queryByText(releasedText)).not.toBeInTheDocument();
    expect(served.assigns).toEqual([]);
  });

  it('says in Turkish that the case changed hands', async () => {
    await withLocale('tr');
    const served = useAssignHandlers(heldByOther);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });
    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    const assign = await screen.findByRole('button', { name: 'Bana ata' });

    served.now = { ...heldByOther, assignedModeratorId: NEXT_HOLDER_ID };
    await user.click(assign);

    expect(
      await screen.findByText(
        'Bu vaka bu arada başka bir moderatöre atandı (7e57ab1e…). Vakanın güncel hâli gösteriliyor; hâlâ almak istiyorsanız yeniden deneyin.',
      ),
    ).toBeInTheDocument();
    served.now = { ...heldByOther, assignedModeratorId: null };
    await user.click(screen.getByRole('button', { name: 'Bana ata' }));
    expect(
      await screen.findByText(
        'Bu vaka artık kimseye atanmış değil. Vakanın güncel hâli gösteriliyor; hâlâ almak istiyorsanız kendinize atayın.',
      ),
    ).toBeInTheDocument();
  });

  it('asks in Turkish whether to take over a case another moderator holds', async () => {
    await withLocale('tr');
    useAssignHandlers(heldByOther);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.click(await screen.findByRole('button', { name: 'Bana ata' }));

    const dialog = await screen.findByRole('dialog', { name: 'Vaka devralınsın mı?' });
    expect(dialog).toHaveTextContent(
      'Bu vaka başka bir moderatöre atanmış (0b8f6c3a…). Devralırsanız vaka size atanır.',
    );
    expect(within(dialog).getByRole('button', { name: 'Devral' })).toBeInTheDocument();
  });

  it('says that the case was just assigned to another moderator, and shows it as it is now', async () => {
    useAssignHandlers(null, () =>
      HttpResponse.json(apiErrorBody('CASE_ASSIGNED', 'The case was just assigned to another moderator.'), {
        status: 409,
      }),
    );
    const detail = await openFirstCase(['ADMIN']);

    await userEvent.setup().click(await within(detail).findByRole('button', { name: /Assign to me/ }));

    expect(
      await within(detail).findByText(
        'This case was just assigned to another moderator. It now shows as it is; try again if you still want it.',
      ),
    ).toBeInTheDocument();
    expect(await within(detail).findByRole('link', { name: 'Open account 0b8f6c3a…' })).toBeInTheDocument();
  });
});

// An account decision acts on a person at once, so the admin confirms it before it is sent.
describe('ModerationPage confirming account decisions', () => {
  /** The body of every resolution request, in order. */
  function useResolveHandler() {
    const resolutions: unknown[] = [];
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, async ({ request }) => {
        const body = (await request.json()) as { action: string };
        resolutions.push(body);
        return HttpResponse.json({ ...openCase, status: 'RESOLVED', resolutionAction: body.action });
      }),
    );
    return resolutions;
  }

  it('asks before suspending a user, and sends nothing when cancelled', async () => {
    useUserCaseHandlers();
    const resolutions = useResolveHandler();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Abuse or harassment/ }));
    await user.selectOptions(await screen.findByLabelText(/Resolve with action/), 'SUSPEND_USER');
    await user.click(screen.getByRole('button', { name: 'Resolve case' }));

    const dialog = await screen.findByRole('dialog', { name: 'Suspend this user?' });
    expect(dialog).toHaveTextContent('The account is suspended: the user can no longer use the app.');
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await new Promise((settle) => setTimeout(settle, 50));
    expect(resolutions).toEqual([]);
    expect(screen.getByLabelText(/Resolve with action/)).toHaveValue('SUSPEND_USER');
  });

  it.each([
    ['SUSPEND_USER', 'Suspend this user?', 'Suspend user'],
    ['RESTORE_USER', 'Lift this user’s suspension?', 'Restore user'],
    ['DEDUCT_POINTS', 'Deduct points from this user?', 'Deduct points'],
    ['REDUCE_TRUST', 'Reduce this user’s trust score?', 'Reduce trust'],
  ])('sends %s once the admin confirms it', async (action, title, confirmLabel) => {
    useUserCaseHandlers();
    const resolutions = useResolveHandler();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Abuse or harassment/ }));
    await user.selectOptions(await screen.findByLabelText(/Resolve with action/), action);
    await user.type(screen.getByLabelText(CASE_NOTE), 'Seen in three reports');
    await user.click(screen.getByRole('button', { name: 'Resolve case' }));
    const dialog = await screen.findByRole('dialog', { name: title });
    expect(resolutions).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: confirmLabel }));

    await waitFor(() => expect(resolutions).toEqual([{ action, note: 'Seen in three reports' }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('sends a decision about a spot at once', async () => {
    useModerationHandlers();
    const resolutions = useResolveHandler();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    await user.selectOptions(await screen.findByLabelText(/Resolve with action/), 'REJECT');
    await user.click(screen.getByRole('button', { name: 'Resolve case' }));

    await waitFor(() => expect(resolutions).toEqual([{ action: 'REJECT', note: null }]));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('asks in Turkish before suspending a user', async () => {
    await withLocale('tr');
    useUserCaseHandlers();
    useResolveHandler();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /kötüye kullanım/ }));
    await user.selectOptions(await screen.findByLabelText(/Eylemle çöz/), 'SUSPEND_USER');
    await user.click(screen.getByRole('button', { name: 'Vakayı çöz' }));

    const dialog = await screen.findByRole('dialog', { name: 'Kullanıcı askıya alınsın mı?' });
    expect(dialog).toHaveTextContent('Hesap askıya alınır: kullanıcı uygulamayı artık kullanamaz.');
    expect(within(dialog).getByRole('button', { name: 'Kullanıcıyı askıya al' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'İptal' })).toBeInTheDocument();
  });
});

// The admin sees what an appeal is about and what accepting it gives back, and confirms either answer.
describe('ModerationPage appeal decisions', () => {
  const pointsAppeal: ModerationAppeal = {
    ...openAppeal,
    caseTargetType: 'USER',
    caseTargetId: openAppeal.appealUserId,
    caseReason: 'SPAM_BEHAVIOR',
    caseResolutionAction: 'DEDUCT_POINTS',
    caseResolvedAt: '2026-06-11T09:10:00Z',
  };
  const pointsBack = 'The points this decision took are given back.';

  /** Reads of the appealed case, and the body of every resolution sent. */
  function useAppealHandlers(appeals: ModerationAppeal[], appealedCase: ModerationCase | null = openCase) {
    const calls = { caseReads: 0, resolutions: [] as unknown[] };
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/appeals`, () => HttpResponse.json(appeals)),
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => {
        calls.caseReads += 1;
        return appealedCase
          ? HttpResponse.json(appealedCase)
          : HttpResponse.json(apiErrorBody('CASE_NOT_FOUND', 'Not found.'), { status: 404 });
      }),
      http.post(`${API_BASE}/moderation/appeals/${openAppeal.id}/resolve`, async ({ request }) => {
        const body = (await request.json()) as { accepted: boolean };
        calls.resolutions.push(body);
        return HttpResponse.json({ ...appeals[0], status: body.accepted ? 'ACCEPTED' : 'REJECTED' });
      }),
    );
    return calls;
  }

  it('shows the appealed decision from the appeal itself, and what accepting gives back', async () => {
    const calls = useAppealHandlers([pointsAppeal]);
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(await screen.findByText('Appealed decision: Deduct points (case opened for: Spam)')).toBeInTheDocument();
    expect(screen.getByText(/^Decided /)).toBeInTheDocument();
    expect(screen.getByText('If accepted:')).toBeInTheDocument();
    expect(screen.getByText(pointsBack)).toBeInTheDocument();
    expect(calls.caseReads).toBe(0);
  });

  it('repeats what accepting gives back, and accepts only once the admin confirms', async () => {
    const calls = useAppealHandlers([pointsAppeal]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByLabelText('Accept'));
    await user.click(screen.getByRole('button', { name: 'Resolve appeal' }));
    const dialog = await screen.findByRole('dialog', { name: 'Accept this appeal?' });
    expect(dialog).toHaveTextContent(pointsBack);
    expect(calls.resolutions).toEqual([]);
    await user.click(within(dialog).getByRole('button', { name: 'Accept appeal' }));

    await waitFor(() => expect(calls.resolutions).toEqual([{ accepted: true, note: null }]));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('says that rejecting an appeal keeps the decision, and rejects only once confirmed', async () => {
    const calls = useAppealHandlers([pointsAppeal]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByLabelText('Reject'));
    await user.type(screen.getByLabelText(APPEAL_NOTE), 'Checked twice');
    await user.click(screen.getByRole('button', { name: 'Resolve appeal' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this appeal?' });
    expect(dialog).toHaveTextContent('The decision stands and nothing is given back.');
    await user.click(within(dialog).getByRole('button', { name: 'Reject appeal' }));

    await waitFor(() => expect(calls.resolutions).toEqual([{ accepted: false, note: 'Checked twice' }]));
  });

  it('sends nothing when the admin cancels an appeal decision', async () => {
    const calls = useAppealHandlers([pointsAppeal]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByLabelText('Accept'));
    await user.click(screen.getByRole('button', { name: 'Resolve appeal' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await new Promise((settle) => setTimeout(settle, 50));
    expect(calls.resolutions).toEqual([]);
  });

  it.each([
    [
      'SUSPEND_USER',
      'USER',
      'Appealed decision: Suspend user (case opened for: Spam)',
      'The suspension from this decision is lifted. If the account was suspended again later, that suspension stays in force.',
    ],
    [
      'REDUCE_TRUST',
      'USER',
      'Appealed decision: Reduce trust (case opened for: Spam)',
      'The trust score this decision took is given back; a trust score never goes above 100.',
    ],
    [
      'REJECT',
      'PARKING_SPOT',
      'Appealed decision: Reject (case opened for: Spam)',
      'Any points and trust score this rejection took from the spot owner are given back (rejecting a spot that was never published took nothing). The spot is not restored.',
    ],
    // Retired for new decisions; a stored one keeps its label and can still be appealed.
    [
      'MARK_RISKY',
      'PARKING_SPOT',
      'Appealed decision: Mark risky (case opened for: Spam)',
      'Any points and trust score this rejection took from the spot owner are given back (rejecting a spot that was never published took nothing). The spot is not restored.',
    ],
  ])('says what accepting an appeal against %s gives back', async (action, targetType, decision, givesBack) => {
    useAppealHandlers([{ ...pointsAppeal, caseResolutionAction: action, caseTargetType: targetType }]);
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(await screen.findByText(decision)).toBeInTheDocument();
    expect(screen.getByText(givesBack)).toBeInTheDocument();
  });

  it('reads the appealed decision from its case on an older server', async () => {
    const calls = useAppealHandlers([openAppeal], {
      ...userCase,
      status: 'RESOLVED',
      resolutionAction: 'SUSPEND_USER',
      resolvedAt: '2026-06-11T09:10:00Z',
    });
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(
      await screen.findByText('Appealed decision: Suspend user (case opened for: Abuse or harassment)'),
    ).toBeInTheDocument();
    expect(screen.getByText(/^The suspension from this decision is lifted\. If the account/)).toBeInTheDocument();
    expect(calls.caseReads).toBeGreaterThan(0);
  });

  // The appeal names the decision in open strings: one this build does not know reads as unknown,
  // never as the raw value or what an i18next lookup of it returns.
  it.each(['SOMETHING_NEW', '__proto__', 'a:b'])(
    'shows an appealed action it does not know (%s) as unknown, and says in general terms what accepting gives back',
    async (action) => {
      useAppealHandlers([{ ...pointsAppeal, caseResolutionAction: action }]);
      renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

      expect(await screen.findByText('Appealed decision: Unknown (case opened for: Spam)')).toBeInTheDocument();
      expect(
        screen.getByText(
          'What the decision cost the user is given back once: a suspension is lifted, and points and trust score taken are given back. A spot is not restored.',
        ),
      ).toBeInTheDocument();
    },
  );

  it.each(['SOMETHING_NEW', '__proto__', 'a:b'])(
    'shows a case reason it does not know (%s) as unknown',
    async (reason) => {
      useAppealHandlers([{ ...pointsAppeal, caseReason: reason }]);
      renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

      expect(
        await screen.findByText('Appealed decision: Deduct points (case opened for: Unknown)'),
      ).toBeInTheDocument();
      expect(screen.getByText(pointsBack)).toBeInTheDocument();
    },
  );

  it('says in general terms what accepting gives back when the decision cannot be read', async () => {
    useAppealHandlers([openAppeal], null);
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(
      await screen.findByText(
        'What the decision cost the user is given back once: a suspension is lifted, and points and trust score taken are given back. A spot is not restored.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Appealed decision/)).not.toBeInTheDocument();
  });

  it('shows in Turkish what accepting gives back, and asks before accepting', async () => {
    await withLocale('tr');
    useAppealHandlers([pointsAppeal]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(
      await screen.findByText('İtiraz edilen karar: Puan düş (vakanın açılma nedeni: Spam)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Kabul edilirse:')).toBeInTheDocument();
    expect(screen.getByText('Bu kararla düşülen puan geri verilir.')).toBeInTheDocument();
    await user.click(screen.getByLabelText('Kabul et'));
    await user.click(screen.getByRole('button', { name: 'İtirazı çöz' }));

    const dialog = await screen.findByRole('dialog', { name: 'İtiraz kabul edilsin mi?' });
    expect(dialog).toHaveTextContent('Bu kararla düşülen puan geri verilir.');
    expect(within(dialog).getByRole('button', { name: 'İtirazı kabul et' })).toBeInTheDocument();
  });

  it('says in Turkish that accepting lifts the suspension from the decision, and not a later one', async () => {
    await withLocale('tr');
    useAppealHandlers([{ ...pointsAppeal, caseResolutionAction: 'SUSPEND_USER' }]);
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(
      await screen.findByText(
        'Bu kararın getirdiği askı kaldırılır. Hesap daha sonra yeniden askıya alındıysa o askı sürer.',
      ),
    ).toBeInTheDocument();
  });
});

// A case about a published spot that has since ended stays open, and its decision still counts.
describe('ModerationPage cases about an ended spot', () => {
  const endedCase: ModerationCase = {
    ...openCase,
    spotEndedAt: '2026-06-11T09:20:00Z',
    spotEndReason: 'EXPIRED',
  };

  function useCaseHandlers(found: ModerationCase) {
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([found])),
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(found)),
    );
  }

  it('marks the case in the list and says in the detail that the spot ended, still decidable', async () => {
    useCaseHandlers(endedCase);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const item = await screen.findByRole('button', { name: /Fake photo/ });
    expect(within(item).getByText('Spot ended')).toBeInTheDocument();
    await userEvent.setup().click(item);

    const detail = screen.getByRole('region', { name: 'Case detail' });
    const ended = await within(detail).findByText(/^The spot ended /);
    expect(ended).toHaveTextContent('(its time ran out)');
    expect(ended).toHaveTextContent(
      'The case stays open and a decision still counts: rejecting this published spot gives its owner the same penalty, which the owner can appeal. The spot itself does not change.',
    );
    expect(within(detail).getByRole('button', { name: 'Resolve case' })).toBeEnabled();
  });

  it.each([
    ['FILLED', '(it was reported filled)'],
    ['CLAIMED', '(it was taken)'],
    ['OWNER_SUSPENDED', '(its owner’s account was suspended)'],
    ['WITHDRAWN_BY_OWNER', '(its owner withdrew it)'],
  ])('says how the spot ended: %s', async (reason, words) => {
    useCaseHandlers({ ...endedCase, spotEndReason: reason });
    const detail = await openFirstCase(['MODERATOR']);

    expect(await within(detail).findByText(/^The spot ended /)).toHaveTextContent(words);
  });

  it('says in Turkish that the owner took the spot back', async () => {
    await withLocale('tr');
    useCaseHandlers({ ...endedCase, spotEndReason: 'WITHDRAWN_BY_OWNER' });
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });
    await userEvent.setup().click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));

    expect(await screen.findByText(/\(sahibi geri çekti\)/)).toBeInTheDocument();
  });

  // The reason is an open string: a value that is a namespace or an object key to i18next is
  // still only a way of ending this build does not know.
  it.each(['SOMETHING_NEW', '__proto__', 'a:b'])('names no way of ending that it does not know: %s', async (reason) => {
    useCaseHandlers({ ...endedCase, spotEndReason: reason });
    const detail = await openFirstCase(['MODERATOR']);

    const ended = await within(detail).findByText(/^The spot ended /);
    expect(ended).toHaveTextContent(/^The spot ended · .+\. The case stays open/);
    expect(ended).not.toHaveTextContent(reason);
    expect(ended).not.toHaveTextContent('(');
  });

  it('says nothing of an ending for a closed case', async () => {
    useCaseHandlers({ ...endedCase, status: 'RESOLVED', resolutionAction: 'REJECT', resolvedAt: '2026-06-11T10:00:00Z' });
    const detail = await openFirstCase(['MODERATOR']);

    expect(await within(detail).findByText(/Reject ·/)).toBeInTheDocument();
    expect(screen.queryByText('Spot ended')).not.toBeInTheDocument();
    expect(within(detail).queryByText(/^The spot ended /)).not.toBeInTheDocument();
  });

  it('says nothing of an ending against an older server', async () => {
    useCaseHandlers(openCase);
    const detail = await openFirstCase(['MODERATOR']);

    expect(await within(detail).findByRole('button', { name: 'Resolve case' })).toBeEnabled();
    expect(screen.queryByText('Spot ended')).not.toBeInTheDocument();
    expect(within(detail).queryByText(/^The spot ended /)).not.toBeInTheDocument();
  });

  it('says in Turkish that the spot ended', async () => {
    await withLocale('tr');
    useCaseHandlers(endedCase);
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const item = await screen.findByRole('button', { name: /Sahte fotoğraf/ });
    expect(within(item).getByText('Park yeri sona erdi')).toBeInTheDocument();
    await userEvent.setup().click(item);

    const detail = screen.getByRole('region', { name: 'Vaka detayı' });
    const ended = await within(detail).findByText(/^Park yeri sona erdi ·/);
    expect(ended).toHaveTextContent('(süresi doldu)');
    expect(ended).toHaveTextContent(
      'Vaka açık kalır ve karar yine sayılır: yayınlanmış bu yerin reddi, sahibine aynı cezayı getirir ve sahibi buna itiraz edebilir. Yerin kendisi değişmez.',
    );
  });
});

describe('ModerationPage round 3 (small photos, Turkish form messages, retries)', () => {
  it('asks for the small copy for the queue thumbnail and the original only when opened', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    const variants: Array<string | null> = [];
    server.use(
      http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, ({ params, request }) => {
        const variant = new URL(request.url).searchParams.get('variant');
        variants.push(variant);
        return HttpResponse.json({
          spotId: params.spotId,
          mediaId: '0b8f6c3a-0000-0000-0000-0000000000d9',
          accessUrl: `https://signed.example/${String(params.spotId)}-${variant ?? 'original'}.jpg`,
          expiresAt: new Date(Date.now() + 5 * MINUTE_MS).toISOString(),
          variant: variant ?? 'original',
        });
      }),
    );
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    const [item] = await reviewQueueItems();
    expect(within(item).getByRole('img', { name: 'Photo of the spot waiting for review' })).toHaveAttribute(
      'src',
      `https://signed.example/${OLDER_SPOT_ID}-small.jpg`,
    );
    expect(variants).toEqual(['small']);
    // The small copy has its own cache entry: it never stands in for the original elsewhere.
    expect(queryClient.getQueryData(['parking', 'spot', OLDER_SPOT_ID, 'media-access-url'])).toBeUndefined();

    await user.click(within(item).getByRole('button', { name: 'Show full size' }));

    expect(
      await within(item).findByRole('img', { name: 'Full-size photo of the spot waiting for review' }),
    ).toHaveAttribute('src', `https://signed.example/${OLDER_SPOT_ID}-original.jpg`);
    expect(variants).toEqual(['small', null]);
  });

  it('reuses the answer for the full view when the server has no small copy', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let linkCalls = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, ({ params }) => {
        linkCalls += 1;
        // An older media-service: no `variant` in the answer, which means the original.
        return HttpResponse.json({
          spotId: params.spotId,
          mediaId: '0b8f6c3a-0000-0000-0000-0000000000d9',
          accessUrl: `https://signed.example/${String(params.spotId)}.jpg`,
          expiresAt: new Date(Date.now() + 5 * MINUTE_MS).toISOString(),
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Show full size' }));

    expect(
      within(item).getByRole('img', { name: 'Full-size photo of the spot waiting for review' }),
    ).toHaveAttribute('src', `https://signed.example/${OLDER_SPOT_ID}.jpg`);
    expect(linkCalls).toBe(1);
  });

  it('offers a fresh link when the full-size photo is refused', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let originalLinks = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, ({ params, request }) => {
        const variant = new URL(request.url).searchParams.get('variant');
        if (variant === null) originalLinks += 1;
        const name = variant ?? `original-${originalLinks}`;
        return HttpResponse.json({
          spotId: params.spotId,
          mediaId: '0b8f6c3a-0000-0000-0000-0000000000d9',
          accessUrl: `https://signed.example/${String(params.spotId)}-${name}.jpg`,
          expiresAt: new Date(Date.now() + 5 * MINUTE_MS).toISOString(),
          variant: variant ?? 'original',
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Show full size' }));
    const full = await within(item).findByRole('img', { name: 'Full-size photo of the spot waiting for review' });
    expect(full).toHaveAttribute('src', `https://signed.example/${OLDER_SPOT_ID}-original-1.jpg`);

    // The signed link expired or was refused (403): the browser reports a broken image.
    fireEvent.error(full);

    expect(within(item).getByText('Photo unavailable')).toBeInTheDocument();
    await user.click(within(item).getByRole('button', { name: 'Load the photo again' }));

    expect(
      await within(item).findByRole('img', { name: 'Full-size photo of the spot waiting for review' }),
    ).toHaveAttribute('src', `https://signed.example/${OLDER_SPOT_ID}-original-2.jpg`);
    expect(originalLinks).toBe(2);
  });

  it('asks for the original link when the reused full-size photo is refused', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    let linkCalls = 0;
    server.use(
      http.get(`${API_BASE}/parking/spots/:spotId/media-access-url`, ({ params }) => {
        linkCalls += 1;
        // An older media-service: no `variant`, so the thumbnail's answer is the original.
        return HttpResponse.json({
          spotId: params.spotId,
          mediaId: '0b8f6c3a-0000-0000-0000-0000000000d9',
          accessUrl: `https://signed.example/${String(params.spotId)}-${linkCalls}.jpg`,
          expiresAt: new Date(Date.now() + 5 * MINUTE_MS).toISOString(),
        });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    await user.click(within(item).getByRole('button', { name: 'Show full size' }));
    fireEvent.error(within(item).getByRole('img', { name: 'Full-size photo of the spot waiting for review' }));
    await user.click(within(item).getByRole('button', { name: 'Load the photo again' }));

    expect(
      await within(item).findByRole('img', { name: 'Full-size photo of the spot waiting for review' }),
    ).toHaveAttribute('src', `https://signed.example/${OLDER_SPOT_ID}-2.jpg`);
    expect(linkCalls).toBe(2);
  });

  it('says in Turkish that a case needs an action', async () => {
    await withLocale('tr');
    useModerationHandlers();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Sahte fotoğraf/ }));
    await user.click(await screen.findByRole('button', { name: 'Vakayı çöz' }));

    expect(await screen.findByText('Vakayı çözmek için bir eylem seçin.')).toBeInTheDocument();
    expect(screen.queryByText('Select an action')).not.toBeInTheDocument();
  });

  it('says in Turkish that an appeal needs a decision', async () => {
    await withLocale('tr');
    useModerationHandlers();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: 'İtirazı çöz' }));

    expect(await screen.findByText('Kabul veya ret seçin.')).toBeInTheDocument();
    expect(screen.queryByText('Choose accept or reject')).not.toBeInTheDocument();
  });

  it('asks again for a case list that failed to load', async () => {
    useModerationHandlers();
    let fail = true;
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () =>
        fail
          ? HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Boom.'), { status: 500 })
          : HttpResponse.json([openCase]),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const retries = await screen.findAllByRole('button', { name: 'Try again' });
    fail = false;
    await user.click(retries[0]);

    expect(await screen.findByRole('button', { name: /Fake photo/ })).toBeInTheDocument();
  });
});

describe('ModerationPage case and appeal lists', () => {
  /** Rows of a list, each with an id that ends in its number. */
  function rowsOf<T extends { id: string }>(row: T, from: number, count: number): T[] {
    return Array.from({ length: count }, (_, index) => ({
      ...row,
      id: `0b8f6c3a-0000-0000-0001-${String(from + index).padStart(12, '0')}`,
    }));
  }

  /** Answers a list as the server does, by `status`, `page` and `size`, and keeps every query asked. */
  function usePagedList<T extends { id: string; status: string }>(path: string, all: T[]) {
    const asked: string[] = [];
    server.use(
      http.get(`${API_BASE}${path}`, ({ request }) => {
        const { search, searchParams } = new URL(request.url);
        asked.push(search);
        const status = searchParams.get('status');
        const page = Number(searchParams.get('page') ?? 0);
        const size = Number(searchParams.get('size') ?? 200);
        const rows = all.filter((row) => status === null || row.status === status);
        return HttpResponse.json(rows.slice(page * size, (page + 1) * size));
      }),
    );
    return asked;
  }

  const spamCase: ModerationCase = { ...openCase, reason: 'SPAM_BEHAVIOR' };

  it('opens with every undecided case, a taken one too, and asks for one status on request', async () => {
    useModerationHandlers();
    const asked = usePagedList<ModerationCase>('/moderation/cases', [
      openCase,
      { ...spamCase, id: '0b8f6c3a-0000-0000-0000-0000000000c7', status: 'IN_REVIEW' },
    ]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    expect(await screen.findByRole('button', { name: /Fake photo/ })).toBeInTheDocument();
    // "Assign to me" puts a case in review: it must not leave the list its moderator comes back to.
    expect(screen.getByRole('button', { name: /Spam/ })).toBeInTheDocument();
    expect(asked).toEqual(['?page=0&size=50']);

    const caseFilter = screen.getByLabelText('Filter by status');
    expect(caseFilter).toHaveDisplayValue('All (undecided first)');
    await user.selectOptions(caseFilter, 'Open');

    await waitFor(() => expect(screen.queryByRole('button', { name: /Spam/ })).not.toBeInTheDocument());
    expect(asked.at(-1)).toBe('?status=OPEN&page=0&size=50');
  });

  it('reads older cases page by page, lists each once and moves the keyboard to the first new one', async () => {
    useModerationHandlers();
    const all = [...rowsOf(openCase, 0, 50), ...rowsOf(spamCase, 50, 3)];
    const asked = usePagedList('/moderation/cases', all);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    expect(await screen.findAllByRole('button', { name: /Fake photo/ })).toHaveLength(50);
    // A case opened meanwhile moves every row down by one: the last row of page one comes again.
    all.unshift(...rowsOf({ ...openCase, reason: 'OLD_PHOTO' as const }, 90, 1));
    await user.click(screen.getByRole('button', { name: 'Older' }));

    const older = await screen.findAllByRole('button', { name: /Spam/ });
    expect(older).toHaveLength(3);
    expect(screen.getAllByRole('button', { name: /Fake photo/ })).toHaveLength(50);
    expect(older[0]).toHaveFocus();
    expect(asked.at(-1)).toBe('?page=1&size=50');
    // The second page was not full, so there is no third.
    expect(screen.queryByRole('button', { name: 'Older' })).not.toBeInTheDocument();
  });

  it('moves the keyboard to the last case when the last page brings nothing new', async () => {
    useModerationHandlers();
    const all = rowsOf(openCase, 0, 50);
    usePagedList('/moderation/cases', all);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: 'Older' }));

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Older' })).not.toBeInTheDocument());
    const cases = screen.getAllByRole('button', { name: /Fake photo/ });
    expect(cases).toHaveLength(50);
    expect(cases.at(-1)).toHaveFocus();
  });

  it('keeps the cases it has when an older page fails, and asks for that page again', async () => {
    useModerationHandlers();
    const rows = [...rowsOf(openCase, 0, 50), ...rowsOf(spamCase, 50, 1)];
    let failures = 1;
    server.use(
      http.get(`${API_BASE}/moderation/cases`, ({ request }) => {
        const page = Number(new URL(request.url).searchParams.get('page'));
        if (page === 1 && failures > 0) {
          failures -= 1;
          return HttpResponse.json(apiErrorBody('INVALID_REQUEST', 'No.'), { status: 400 });
        }
        return HttpResponse.json(rows.slice(page * 50, (page + 1) * 50));
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: 'Older' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getAllByRole('button', { name: /Fake photo/ })).toHaveLength(50);
    // The pressed button is still there, so the keyboard keeps its place.
    expect(screen.getByRole('button', { name: 'Older' })).toHaveFocus();
    await user.click(retry);

    expect(await screen.findByRole('button', { name: /Spam/ })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('leaves the keyboard in another field that was used while older cases loaded', async () => {
    useModerationHandlers();
    let arrive = () => {};
    const underway = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    server.use(
      http.get(`${API_BASE}/moderation/cases`, async ({ request }) => {
        if (new URL(request.url).searchParams.get('page') !== '1') return HttpResponse.json(rowsOf(openCase, 0, 50));
        await underway;
        return HttpResponse.json(rowsOf(spamCase, 50, 1));
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: 'Older' }));
    const appealFilter = screen.getByLabelText('Filter appeals by status');
    await user.click(appealFilter);
    arrive();

    expect(await screen.findByRole('button', { name: /Spam/ })).toBeInTheDocument();
    expect(appealFilter).toHaveFocus();
  });

  it('leaves the keyboard on the filter when another list is chosen while older cases load', async () => {
    useModerationHandlers();
    const resolved = rowsOf({ ...spamCase, status: 'RESOLVED' as const, resolutionAction: 'REJECT' as const }, 500, 4);
    server.use(
      http.get(`${API_BASE}/moderation/cases`, async ({ request }) => {
        const { searchParams } = new URL(request.url);
        if (searchParams.get('status') === 'RESOLVED') return HttpResponse.json(resolved);
        // Older cases stay on their way until the test is over.
        if (searchParams.get('page') === '1') await delay('infinite');
        return HttpResponse.json(rowsOf(openCase, 0, 50));
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });
    const caseFilter = await screen.findByLabelText('Filter by status');
    // Read once before, so choosing it again shows its rows at once.
    await user.selectOptions(caseFilter, 'Resolved');
    await screen.findAllByRole('button', { name: /Spam/ });
    await user.selectOptions(caseFilter, 'All (undecided first)');

    await user.click(await screen.findByRole('button', { name: 'Older' }));
    await user.selectOptions(caseFilter, 'Resolved');

    expect(await screen.findAllByRole('button', { name: /Spam/ })).toHaveLength(4);
    expect(caseFilter).toHaveFocus();
  });

  it('opens with the open appeals, and filters them by status', async () => {
    useModerationHandlers();
    const asked = usePagedList<ModerationAppeal>('/moderation/appeals', [
      openAppeal,
      { ...openAppeal, id: '0b8f6c3a-0000-0000-0000-0000000000a7', status: 'REJECTED', note: 'Second try.' },
    ]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    expect(await screen.findByText('Please reconsider.')).toBeInTheDocument();
    expect(screen.queryByText('Second try.')).not.toBeInTheDocument();
    expect(asked).toEqual(['?status=OPEN&page=0&size=50']);

    const appealFilter = screen.getByLabelText('Filter appeals by status');
    await user.selectOptions(appealFilter, 'Rejected');
    expect(await screen.findByText('Second try.')).toBeInTheDocument();
    expect(screen.queryByText('Please reconsider.')).not.toBeInTheDocument();

    await user.selectOptions(appealFilter, 'Accepted');
    expect(await screen.findByText('No appeals with status Accepted')).toBeInTheDocument();
  });

  it('offers older appeals when a page is full', async () => {
    useModerationHandlers();
    usePagedList<ModerationAppeal>('/moderation/appeals', [
      ...rowsOf(openAppeal, 0, 50),
      ...rowsOf({ ...openAppeal, note: 'The oldest one.' }, 50, 1),
    ]);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    await screen.findAllByText('Please reconsider.');
    await user.click(screen.getByRole('button', { name: 'Older' }));

    expect(await screen.findByText('The oldest one.')).toBeInTheDocument();
  });

  // Approved after the time to publish ran out: without the mark it reads like a published spot.
  it('marks a case whose approval came too late, in the list and on the case', async () => {
    useModerationHandlers();
    const late: ModerationCase = {
      ...openCase,
      status: 'REJECTED',
      resolutionAction: 'APPROVE',
      resolvedAt: '2026-06-11T09:40:00Z',
      approvalTooLate: true,
    };
    const inTime = { ...late, id: '0b8f6c3a-0000-0000-0000-0000000000c7', reason: 'OLD_PHOTO' as const, approvalTooLate: false };
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([late, inTime])),
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(late)),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const lateRow = await screen.findByRole('button', { name: /Fake photo/ });
    expect(lateRow).toHaveTextContent('Approved too late');
    expect(screen.getByRole('button', { name: /Old photo/ })).not.toHaveTextContent('Approved too late');

    await user.click(lateRow);
    expect(
      await screen.findByText(
        'The approval came after the time to publish had run out: the spot was not published.',
      ),
    ).toBeInTheDocument();
  });
});

describe('ModerationPage reports without a case, their target (RVP-1)', () => {
  it('says what each report is about, with the way there', async () => {
    useModerationHandlers();
    const accountId = '7e57ab1e-0000-4000-8000-0000000000c3';
    const photoId = '7e57ab1e-0000-4000-8000-0000000000c4';
    server.use(
      http.get(`${API_BASE}/moderation/reports`, () =>
        HttpResponse.json([
          staffReport({ id: 'spot', caseId: null }),
          staffReport({ id: 'account', caseId: null, targetType: 'USER', targetId: accountId }),
          staffReport({ id: 'photo', caseId: null, targetType: 'MEDIA', targetId: photoId }),
          // The reporter and the text are withheld (#908), the target is not.
          staffReport({ id: 'withheld', caseId: null, reporterUserId: null, description: null, targetId: OLDER_SPOT_ID }),
          staffReport({ id: 'new-kind', caseId: null, targetType: '__proto__', targetId: 'something' }),
          staffReport({ id: 'no-target', caseId: null, targetType: null, targetId: null }),
        ]),
      ),
    );
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    const heading = await screen.findByRole('heading', { name: 'Reports without a case' });
    const rows = await within(heading.parentElement!).findAllByRole('listitem');
    expect(rows).toHaveLength(6);
    const [spot, account, photo, withheld, newKind, noTarget] = rows as HTMLElement[];
    expect(spot).toHaveTextContent(`Parking spot: ${openCase.targetId}`);
    expect(within(spot!).getByRole('link', { name: openCase.targetId })).toHaveAttribute(
      'href',
      `/spots/${openCase.targetId}`,
    );
    expect(account).toHaveTextContent('User: 7e57ab1e…');
    expect(within(account!).getByRole('link', { name: 'Open account 7e57ab1e…' })).toHaveAttribute(
      'href',
      `/admin/users/${accountId}`,
    );
    expect(photo).toHaveTextContent(`Photo: ${photoId}`);
    expect(within(photo!).queryByRole('link', { name: photoId })).not.toBeInTheDocument();
    expect(withheld).toHaveTextContent('might be yours');
    expect(within(withheld!).getByRole('link', { name: OLDER_SPOT_ID })).toBeInTheDocument();
    expect(newKind).toHaveTextContent('Unknown: something');
    expect(noTarget).not.toHaveTextContent('Unknown');
  });
});

// Someone else decides while the case or the appeal is open here: the server refuses with 409.
describe('ModerationPage after a refusal (RVP-3)', () => {
  const closedCase: ModerationCase = {
    ...openCase,
    status: 'RESOLVED',
    resolutionAction: 'REJECT',
    resolvedAt: '2026-06-11T10:00:00Z',
  };

  /** Refuses `path` with `code`; from then on the server has `now`. */
  function refuse(path: string, code: string, status = 409, now: ModerationCase = closedCase) {
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/${path}`, () => {
        server.use(
          http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([now])),
          http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(now)),
        );
        return HttpResponse.json(apiErrorBody(code, 'Refused.'), { status });
      }),
    );
  }

  it('shows the case as decided, with the refusal, when a colleague was first', async () => {
    useModerationHandlers();
    refuse('resolve', 'INVALID_CASE_STATE');
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);

    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'APPROVE');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    expect(await within(detail).findByText(/it can no longer be assigned or resolved/)).toBeInTheDocument();
    expect(within(detail).queryByRole('button', { name: 'Resolve case' })).not.toBeInTheDocument();
    expect(within(detail).getByText('This case is already closed.')).toBeInTheDocument();
    // The list says so too.
    expect(within(screen.getByRole('button', { name: /Fake photo/ })).getByText('Resolved')).toBeInTheDocument();
  });

  it.each([
    ['INVALID_CASE_STATE', closedCase, 'This case is already closed.'],
    ['CASE_EXPIRED', { ...closedCase, status: 'EXPIRED', resolutionAction: null } as const, /review ended before a decision/],
  ])('shows the same when assigning the case is what was refused with %s', async (code, now, closed) => {
    useModerationHandlers();
    refuse('assign', code, 409, now);
    const detail = await openFirstCase(['MODERATOR']);

    await userEvent.setup().click(await within(detail).findByRole('button', { name: /Assign to me/ }));

    expect(await within(detail).findByText(/it can no longer be assigned or resolved/)).toBeInTheDocument();
    expect(within(detail).getByText(closed)).toBeInTheDocument();
  });

  it('drops an old refusal to assign once a colleague has closed the case', async () => {
    useModerationHandlers();
    refuse('assign', 'CASE_ASSIGNED', 409, { ...openCase, status: 'IN_REVIEW', assignedModeratorId: REPORTER_ID });
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });
    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    const detail = screen.getByRole('region', { name: 'Case detail' });
    await user.click(await within(detail).findByRole('button', { name: /Assign to me/ }));
    expect(await within(detail).findByText(/just assigned to another moderator/)).toBeInTheDocument();

    server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(closedCase)));
    await act(() => queryClient.refetchQueries());

    expect(await within(detail).findByText(/it can no longer be assigned or resolved/)).toBeInTheDocument();
    expect(within(detail).queryByText(/just assigned to another moderator/)).not.toBeInTheDocument();
  });

  it('drops an old refusal to assign once the case is decided from here', async () => {
    useModerationHandlers();
    refuse('assign', 'CASE_ASSIGNED', 409, { ...openCase, status: 'IN_REVIEW', assignedModeratorId: REPORTER_ID });
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);
    await user.click(await within(detail).findByRole('button', { name: /Assign to me/ }));
    expect(await within(detail).findByText(/just assigned to another moderator/)).toBeInTheDocument();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () => {
        server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(closedCase)));
        return HttpResponse.json(closedCase);
      }),
    );

    await user.selectOptions(within(detail).getByLabelText(/Resolve with action/), 'REJECT');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    expect(await within(detail).findByText(/it can no longer be assigned or resolved/)).toBeInTheDocument();
    expect(within(detail).queryByText(/just assigned to another moderator/)).not.toBeInTheDocument();
  });

  it('does not read the case again for a failure that says nothing about it', async () => {
    useModerationHandlers();
    refuse('resolve', 'INTERNAL_ERROR', 500);
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);

    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'APPROVE');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    expect(await within(detail).findByText(/INTERNAL_ERROR/)).toBeInTheDocument();
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(within(detail).getByRole('button', { name: 'Resolve case' })).toBeInTheDocument();
  });

  it('does not read the case again, and keeps the form, when too many requests is the refusal', async () => {
    useModerationHandlers();
    const tooMany = () => HttpResponse.json(apiErrorBody('RATE_LIMITED', 'Slow down.'), { status: 429 });
    let readsAfter = 0;
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () => {
        server.use(
          http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => {
            readsAfter += 1;
            return tooMany();
          }),
        );
        return tooMany();
      }),
    );
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });
    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    const detail = screen.getByRole('region', { name: 'Case detail' });
    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'REJECT');
    await user.type(within(detail).getByLabelText(CASE_NOTE), 'Seen it before');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    expect(await within(detail).findByText(/Too many attempts/)).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(within(detail).getByLabelText(CASE_NOTE)).toHaveValue('Seen it before');
    expect(readsAfter).toBe(0);
  });

  it.each([
    ['assign', 'Could not assign case.'],
    ['resolve', 'Could not resolve case.'],
  ])('tells a failed %s once: in the case, or by a toast to a moderator who has left it', async (path, says) => {
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    useModerationHandlers();
    const requests: (() => void)[] = [];
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/${path}`, async () => {
        await new Promise<void>((resolve) => requests.push(resolve));
        return HttpResponse.error();
      }),
    );
    const user = userEvent.setup();
    const { unmount } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });
    await user.click(await screen.findByRole('button', { name: /Fake photo/ }));
    const detail = screen.getByRole('region', { name: 'Case detail' });
    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'APPROVE');
    const send = within(detail).getByRole('button', { name: path === 'assign' ? /Assign to me/ : 'Resolve case' });

    await user.click(send);
    await waitFor(() => expect(requests).toHaveLength(1));
    requests[0]!();
    expect(await within(detail).findByRole('alert')).toHaveTextContent(says);
    expect(showError).not.toHaveBeenCalled();

    await user.click(send);
    await waitFor(() => expect(requests).toHaveLength(2));
    unmount();
    requests[1]!();
    await waitFor(() =>
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        `Case ${CASE_ID.slice(0, 8)}… (Fake photo): We did not hear back, so it may have gone through all the same. Check before you try again.`,
      ),
    );
  });

  async function answerAppeal(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByLabelText('Accept'));
    await user.click(screen.getByRole('button', { name: 'Resolve appeal' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Accept appeal' }));
  }

  it('takes away an appeal that a colleague answered, and says why', async () => {
    useModerationHandlers();
    let caseReads = 0;
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () => {
        caseReads += 1;
        return HttpResponse.json([openCase]);
      }),
      http.post(`${API_BASE}/moderation/appeals/${openAppeal.id}/resolve`, () => {
        server.use(http.get(`${API_BASE}/moderation/appeals`, () => HttpResponse.json([])));
        return HttpResponse.json(apiErrorBody('INVALID_APPEAL_STATE', 'Already resolved.'), { status: 409 });
      }),
    );
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await answerAppeal(userEvent.setup());

    await waitFor(() => expect(screen.queryByText('Please reconsider.')).not.toBeInTheDocument());
    // The row is gone, and its own message with it.
    expect(showError).toHaveBeenCalledWith('This appeal was already resolved.');
    await waitFor(() => expect(caseReads).toBe(2));
    showError.mockRestore();
  });

  it('keeps an appeal whose answer failed, with its form', async () => {
    useModerationHandlers();
    let appealReads = 0;
    server.use(
      http.get(`${API_BASE}/moderation/appeals`, () => {
        appealReads += 1;
        return HttpResponse.json([openAppeal]);
      }),
      http.post(`${API_BASE}/moderation/appeals/${openAppeal.id}/resolve`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Boom.'), { status: 500 }),
      ),
    );
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await answerAppeal(userEvent.setup());

    expect(await screen.findByText(/INTERNAL_ERROR/)).toBeInTheDocument();
    expect(showError).not.toHaveBeenCalled();
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(appealReads).toBe(1);
    showError.mockRestore();
  });
});

describe('ModerationPage queue decision on a review that is over (RVP-4)', () => {
  it.each([
    ['CASE_EXPIRED', 409, "This spot's review ended before a decision"],
    ['SPOT_NOT_FOUND', 404, 'Not found — it may have been removed.'],
  ])('keeps the row with the reason of %s and the note, until it is removed', async (code, status, reason) => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    server.use(
      http.post(SPOT_DECISION_URL, () => {
        // By now the spot is no longer waiting.
        server.use(http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json([])));
        return HttpResponse.json(apiErrorBody(code, 'Refused.'), { status });
      }),
    );
    const showError = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const user = userEvent.setup();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/moderation'],
    });

    const [item] = await reviewQueueItems();
    await user.type(within(item!).getByLabelText(/Internal note/), 'Blocks the ramp');
    await user.click(within(item!).getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(queryClient.getQueryData(['moderation', 'spot-review-queue'])).toMatchObject({ items: [] }),
    );
    const [kept] = await reviewQueueItems();
    expect(within(kept!).getByText(new RegExp(reason))).toBeInTheDocument();
    expect(within(kept!).getByLabelText(/Internal note/)).toHaveValue('Blocks the ramp');
    expect(within(kept!).getByRole('button', { name: 'Reject' })).toBeDisabled();
    // Nobody else decided it.
    expect(within(kept!).queryByText(/Someone else already decided/)).not.toBeInTheDocument();
    expect(showError).not.toHaveBeenCalled();

    await user.click(within(kept!).getByRole('button', { name: 'Remove from list' }));
    expect(await screen.findByText('No spots waiting')).toBeInTheDocument();
    showError.mockRestore();
  });
});

describe('ModerationPage place of a queue row whose review is over (RVP-4)', () => {
  it('keeps the row between its neighbours', async () => {
    const spots = [
      waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5),
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 20, 10),
      waitingSpot('0b8f6c3a-0000-0000-0000-0000000000e3', 'Newest Street 3', 15, 15),
    ];
    useModerationHandlers(spots);
    server.use(
      http.post(SPOT_DECISION_URL, () => {
        server.use(http.get(`${API_BASE}/parking/review-queue`, () => HttpResponse.json([spots[0], spots[2]])));
        return HttpResponse.json(apiErrorBody('CASE_EXPIRED', 'Refused.'), { status: 409 });
      }),
    );
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });

    const refused = (await reviewQueueItems())[1]!;
    await userEvent.setup().click(within(refused).getByRole('button', { name: 'Reject' }));

    await waitFor(() =>
      expect(queryClient.getQueryData(['moderation', 'spot-review-queue'])).toMatchObject({
        items: [{ id: OLDER_SPOT_ID }, { id: '0b8f6c3a-0000-0000-0000-0000000000e3' }],
      }),
    );
    const rows = await reviewQueueItems();
    expect(rows.map((row) => /(Older|Newer|Newest) Street \d/.exec(row.textContent ?? '')?.[0])).toEqual([
      'Older Street 1',
      'Newer Street 2',
      'Newest Street 3',
    ]);
    expect(within(rows[1]!).getByRole('button', { name: 'Remove from list' })).toBeInTheDocument();
  });
});

describe('ModerationPage case about an erased account (RVP-10)', () => {
  it('names the account as deleted and offers only the dismissal', async () => {
    useModerationHandlers();
    const erased: ModerationCase = { ...userCase, targetId: '00000000-0000-4000-8000-000000000001' };
    server.use(
      http.get(`${API_BASE}/moderation/cases`, () => HttpResponse.json([erased])),
      http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(erased)),
    );
    const { container } = renderWithProviders(<ModerationPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/moderation'],
    });

    const row = await screen.findByRole('button', { name: /Abuse or harassment/ });
    expect(row).toHaveTextContent('User · deleted account ·');
    await userEvent.setup().click(row);

    const detail = screen.getByRole('region', { name: 'Case detail' });
    const action = await within(detail).findByLabelText(/Resolve with action/);
    expect(within(detail).getByText('deleted account')).toBeInTheDocument();
    expect(within(action).getAllByRole('option')).toHaveLength(2);
    expect(within(action).getByRole('option', { name: 'Approve' })).toBeInTheDocument();
    // The stand-in id says nothing to anybody, not in a tooltip either.
    expect(container.innerHTML).not.toContain('00000000-0000-4000-8000-000000000001');
    expect(row).not.toHaveTextContent('00000000');
  });

  it('does not keep an account action chosen that the case no longer offers', async () => {
    useUserCaseHandlers();
    const erased: ModerationCase = { ...userCase, targetId: '00000000-0000-4000-8000-000000000001' };
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () => {
        server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(erased)));
        return HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'The account was erased.'), { status: 409 });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });
    await user.click(await screen.findByRole('button', { name: /Abuse or harassment/ }));
    const detail = screen.getByRole('region', { name: 'Case detail' });
    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'SUSPEND_USER');
    await user.type(within(detail).getByLabelText(CASE_NOTE), 'Third report');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Suspend user' }));
    await within(detail).findByText('deleted account');

    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    expect(await within(detail).findByText('Choose an action to resolve the case.')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(detail).getByLabelText(/Resolve with action/)).toHaveDisplayValue(/Select an action/);
    expect(within(detail).getByLabelText(CASE_NOTE)).toHaveValue('Third report');
  });

  it('does not call a case closed that is still open after the refusal', async () => {
    useUserCaseHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () =>
        HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'The account was erased.'), { status: 409 }),
      ),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await user.click(await screen.findByRole('button', { name: /Abuse or harassment/ }));
    await user.selectOptions(await screen.findByLabelText(/Resolve with action/), 'SUSPEND_USER');
    await user.click(screen.getByRole('button', { name: 'Resolve case' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Suspend user' }));

    expect(
      await screen.findByText('This case does not allow this action in its current state.'),
    ).toBeInTheDocument();
    expect(screen.queryByText('This case is already closed.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Resolve case' })).toBeInTheDocument();
  });
});

describe('ModerationPage form errors for a screen reader (RVP-18)', () => {
  it('ties the missing action to its field and announces it', async () => {
    useModerationHandlers();
    const detail = await openFirstCase(['MODERATOR']);
    const action = await within(detail).findByLabelText(/Resolve with action/);
    expect(action).not.toHaveAttribute('aria-invalid');

    await userEvent.setup().click(within(detail).getByRole('button', { name: 'Resolve case' }));

    expect(await within(detail).findByRole('alert')).toHaveTextContent('Choose an action to resolve the case.');
    expect(action).toBeInvalid();
    expect(action).toHaveAccessibleDescription('Choose an action to resolve the case.');
  });

  it('ties the missing answer to an appeal to its choice and announces it', async () => {
    useModerationHandlers();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });
    const choice = await screen.findByRole('radiogroup', { name: 'Decision' });
    expect(choice).not.toHaveAttribute('aria-invalid');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Resolve appeal' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose accept or reject.');
    expect(choice).toBeInvalid();
    expect(choice).toHaveAccessibleDescription('Choose accept or reject.');
    expect(within(choice).getAllByRole('radio')).toHaveLength(2);
  });
});

// The pressed button goes away with its row or its form: the next Tab must not start at the top.
describe('ModerationPage keyboard after a decision (RVP-19)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const THIRD_SPOT_ID = '0b8f6c3a-0000-0000-0000-0000000000e3';

  function acceptQueueDecisions() {
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    server.use(
      http.post(SPOT_DECISION_URL, ({ params }) =>
        HttpResponse.json(spotReviewCase(String(params.spotId), 'REJECT')),
      ),
    );
  }

  it('goes on to the next spot in the queue, to the last one, then to the heading', async () => {
    useModerationHandlers([
      waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5),
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 20, 10),
      waitingSpot(THIRD_SPOT_ID, 'Newest Street 3', 15, 15),
    ]);
    acceptQueueDecisions();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [, newer] = await reviewQueueItems();
    await user.click(within(newer!).getByRole('button', { name: 'Reject' }));
    const third = screen.getByText('Newest Street 3').closest('li')!;
    await waitFor(() => expect(third).toHaveFocus());

    await user.click(within(third).getByRole('button', { name: 'Reject' }));
    const older = screen.getByText('Older Street 1').closest('li')!;
    await waitFor(() => expect(older).toHaveFocus());

    await user.click(within(older).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Spots waiting for review' })).toHaveFocus());
  });

  it('leaves the keyboard where the moderator moved it while the decision was sent', async () => {
    useModerationHandlers([
      waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5),
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 20, 10),
    ]);
    acceptQueueDecisions();
    let answer: (() => void) | undefined;
    server.use(
      http.post(SPOT_DECISION_URL, async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json(spotReviewCase(OLDER_SPOT_ID, 'REJECT'));
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [older, newer] = await reviewQueueItems();
    await user.click(within(older!).getByRole('button', { name: 'Reject' }));
    const note = within(newer!).getByLabelText(/Internal note/);
    await user.click(note);
    await waitFor(() => expect(answer).toBeDefined());
    answer!();

    await waitFor(() => expect(screen.queryByText('Older Street 1')).not.toBeInTheDocument());
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(note).toHaveFocus();
  });

  it('leaves the keyboard in the note of another spot when the review was over', async () => {
    useModerationHandlers([
      waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5),
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 20, 10),
    ]);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    let answer: (() => void) | undefined;
    server.use(
      http.post(SPOT_DECISION_URL, async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        return HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'Decided.'), { status: 409 });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [older, newer] = await reviewQueueItems();
    await user.click(within(older!).getByRole('button', { name: 'Reject' }));
    const note = within(newer!).getByLabelText(/Internal note/);
    await user.click(note);
    await waitFor(() => expect(answer).toBeDefined());
    answer!();

    await within(older!).findByRole('button', { name: 'Remove from list' });
    expect(note).toHaveFocus();
  });

  it('goes to "Remove from list" when the review of the spot was over, then on', async () => {
    useModerationHandlers([
      waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5),
      waitingSpot(NEWER_SPOT_ID, 'Newer Street 2', 20, 10),
    ]);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    server.use(
      http.post(SPOT_DECISION_URL, async () => {
        // The pressed button is busy first, and disabled for good with the answer.
        await delay(50);
        return HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'Decided.'), { status: 409 });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [older, newer] = await reviewQueueItems();
    await user.click(within(older!).getByRole('button', { name: 'Reject' }));
    const remove = await within(older!).findByRole('button', { name: 'Remove from list' });
    await waitFor(() => expect(remove).toHaveFocus());

    await user.click(remove);
    await waitFor(() => expect(newer).toHaveFocus());
  });

  it('stays on the pressed decision while it is on its way, sends it once, and can send it again', async () => {
    useModerationHandlers([waitingSpot(OLDER_SPOT_ID, 'Older Street 1', 25, 5)]);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    let sent = 0;
    server.use(
      http.post(SPOT_DECISION_URL, async () => {
        sent += 1;
        await delay(50);
        return HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 });
      }),
    );
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['MODERATOR'], initialEntries: ['/moderation'] });

    const [item] = await reviewQueueItems();
    const reject = within(item!).getByRole('button', { name: 'Reject' });
    await user.click(reject);
    expect(reject).toHaveAttribute('aria-busy', 'true');
    expect(reject).not.toBeDisabled();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(reject).not.toHaveAttribute('aria-busy'));
    expect(reject).toHaveFocus();
    expect(sent).toBe(1);

    await user.keyboard('{Enter}');
    await waitFor(() => expect(sent).toBe(2));
  });

  const closedCase: ModerationCase = {
    ...openCase,
    status: 'RESOLVED',
    resolutionAction: 'REJECT',
    resolvedAt: '2026-06-11T10:00:00Z',
  };

  function closedBlock(detail: HTMLElement) {
    return within(detail).getByText(/it can no longer be assigned or resolved/).parentElement;
  }

  it.each([
    ['decided', 200],
    ['refused, as a colleague was first', 409],
  ])('goes to the outcome of a case that was %s', async (_how, status) => {
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, () => {
        server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(closedCase)));
        return status === 200
          ? HttpResponse.json(closedCase)
          : HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'Closed.'), { status });
      }),
    );
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);

    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'REJECT');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));

    await within(detail).findByText(/it can no longer be assigned or resolved/);
    await waitFor(() => expect(closedBlock(detail)).toHaveFocus());
  });

  it('goes to the outcome when assigning the case came too late', async () => {
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    useModerationHandlers();
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/assign`, () => {
        server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(closedCase)));
        return HttpResponse.json(apiErrorBody('INVALID_CASE_STATE', 'Closed.'), { status: 409 });
      }),
    );
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);
    await user.click(await within(detail).findByRole('button', { name: 'Assign to me' }));

    await within(detail).findByText(/it can no longer be assigned or resolved/);
    await waitFor(() => expect(closedBlock(detail)).toHaveFocus());
  });

  it('goes to the outcome when the case turns out to be closed before it is taken over', async () => {
    useModerationHandlers();
    let now: ModerationCase = { ...openCase, status: 'IN_REVIEW', assignedModeratorId: REPORTER_ID };
    server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(now)));
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);
    const assign = await within(detail).findByRole('button', { name: 'Assign to me' });
    now = closedCase;
    await user.click(assign);

    await within(detail).findByText(/it can no longer be assigned or resolved/);
    await waitFor(() => expect(closedBlock(detail)).toHaveFocus());
  });

  it('leaves the keyboard where the moderator moved it while the case was decided', async () => {
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    useModerationHandlers();
    let answer: (() => void) | undefined;
    server.use(
      http.post(`${API_BASE}/moderation/cases/${CASE_ID}/resolve`, async () => {
        await new Promise<void>((resolve) => (answer = resolve));
        server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(closedCase)));
        return HttpResponse.json(closedCase);
      }),
    );
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);
    await user.selectOptions(await within(detail).findByLabelText(/Resolve with action/), 'REJECT');
    await user.click(within(detail).getByRole('button', { name: 'Resolve case' }));
    await waitFor(() => expect(answer).toBeDefined());
    const filter = within(screen.getByRole('heading', { name: 'Appeals' }).parentElement!).getByRole('combobox');
    filter.focus();
    answer!();

    await within(detail).findByText(/it can no longer be assigned or resolved/);
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(filter).toHaveFocus();
  });

  it('does not take the keyboard to a case that somebody else closed', async () => {
    useModerationHandlers();
    const { queryClient } = renderWithProviders(<ModerationPage />, {
      authRoles: ['MODERATOR'],
      initialEntries: ['/moderation'],
    });
    await userEvent.setup().click(await screen.findByRole('button', { name: /Fake photo/ }));
    const detail = screen.getByRole('region', { name: 'Case detail' });
    await within(detail).findByLabelText(/Resolve with action/);
    (document.activeElement as HTMLElement).blur();

    server.use(http.get(`${API_BASE}/moderation/cases/${CASE_ID}`, () => HttpResponse.json(closedCase)));
    await act(() => queryClient.refetchQueries());
    await within(detail).findByText(/it can no longer be assigned or resolved/);
    await act(() => new Promise((settle) => setTimeout(settle, 50)));
    expect(document.body).toHaveFocus();
  });

  const secondAppeal: ModerationAppeal = {
    ...openAppeal,
    id: '0b8f6c3a-0000-0000-0000-0000000000a9',
    note: 'The sign was hidden.',
  };

  /** Answers appeals; an answered one leaves the open list and is resolved in the full one, or gone (404). */
  function useAnsweredAppeals(status = 200, code = '') {
    vi.spyOn(toast, 'showSuccess').mockImplementation(() => undefined);
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
    const answered = new Set<string>();
    useModerationHandlers();
    server.use(
      http.get(`${API_BASE}/moderation/appeals`, ({ request }) => {
        const all = [openAppeal, secondAppeal]
          .filter((appeal) => status !== 404 || !answered.has(appeal.id))
          .map((appeal) =>
            answered.has(appeal.id)
              ? { ...appeal, status: 'ACCEPTED' as const, resolvedAt: '2026-06-11T11:00:00Z' }
              : appeal,
          );
        return HttpResponse.json(
          new URL(request.url).searchParams.get('status') ? all.filter((appeal) => appeal.status === 'OPEN') : all,
        );
      }),
      http.post(`${API_BASE}/moderation/appeals/:id/resolve`, ({ params }) => {
        answered.add(String(params.id));
        return status === 200
          ? HttpResponse.json({ ...openAppeal, id: params.id, status: 'ACCEPTED' })
          : HttpResponse.json(apiErrorBody(code, 'Refused.'), { status });
      }),
    );
  }

  async function accept(user: ReturnType<typeof userEvent.setup>, row: HTMLElement) {
    await user.click(within(row).getByLabelText('Accept'));
    await user.click(within(row).getByRole('button', { name: 'Resolve appeal' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Accept appeal' }));
  }

  it.each([
    [200, ''],
    [409, 'INVALID_APPEAL_STATE'],
    [404, 'APPEAL_NOT_FOUND'],
  ])('goes on to the next open appeal, then to the heading (answer %d %s)', async (status, code) => {
    useAnsweredAppeals(status, code);
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });

    await accept(user, (await screen.findByText('Please reconsider.')).closest('li')!);
    const second = screen.getByText('The sign was hidden.').closest('li')!;
    await waitFor(() => expect(second).toHaveFocus());

    await accept(user, second);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Appeals' })).toHaveFocus());
  });

  it('stays on the answered appeal where the list still shows it', async () => {
    useAnsweredAppeals();
    const user = userEvent.setup();
    renderWithProviders(<ModerationPage />, { authRoles: ['ADMIN'], initialEntries: ['/moderation'] });
    const heading = await screen.findByRole('heading', { name: 'Appeals' });
    await user.selectOptions(within(heading.parentElement!).getByRole('combobox'), '');

    const row = (await screen.findByText('Please reconsider.')).closest('li')!;
    await accept(user, row);

    await waitFor(() => expect(within(row).queryByRole('button', { name: 'Resolve appeal' })).not.toBeInTheDocument());
    await waitFor(() => expect(row).toHaveFocus());
  });
});

describe('ModerationPage choosing the selected case again (RVP-20)', () => {
  it('brings the detail back, from the list and from an appeal', async () => {
    const before = Element.prototype.scrollIntoView;
    const scrollIntoView = vi.fn();
    Element.prototype.scrollIntoView = scrollIntoView;
    onTestFinished(() => {
      Element.prototype.scrollIntoView = before;
    });
    useModerationHandlers();
    const user = userEvent.setup();
    const detail = await openFirstCase(['MODERATOR']);
    expect(detail).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Fake photo/ }));
    expect(detail).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledTimes(2);

    await user.click(await screen.findByRole('button', { name: `${CASE_ID.slice(0, 8)}…` }));
    expect(detail).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledTimes(3);
  });
});

// PG-19: the numbers on the admin start page lead here. On a phone the appeals stand under up to fifty cases.
describe('ModerationPage opened at one of its lists', () => {
  /** The elements that were scrolled into view, in order. */
  function watchScrolling(): Element[] {
    const scrolledTo: Element[] = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolledTo.push(this);
    };
    onTestFinished(() => {
      Element.prototype.scrollIntoView = before;
    });
    return scrolledTo;
  }

  /** The cases answer only once they are released, so the lists under them still move. */
  function holdCases() {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${API_BASE}/moderation/cases`, async () => {
        await held;
        return HttpResponse.json([openCase]);
      }),
    );
    return release;
  }

  const openAt = (address: string) =>
    renderWithProviders(
      <main id="main-content">
        <Routes>
          <Route element={<RouteAccessibility />}>
            <Route path="/admin/moderation" element={<ModerationPage />} />
          </Route>
        </Routes>
      </main>,
      { authRoles: ['ADMIN'], initialEntries: [address] },
    );

  it.each([
    ['#spot-reviews', 'Spots waiting for review'],
    ['#cases', 'Cases'],
    ['#appeals', 'Appeals'],
  ])('puts the keyboard on the list named by %s, and shows it once the lists above are there', async (hash, title) => {
    const scrolledTo = watchScrolling();
    useModerationHandlers();
    const release = holdCases();
    const { queryClient } = openAt(`/admin/moderation${hash}`);

    const heading = await screen.findByRole('heading', { name: title });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(await screen.findByText('Please reconsider.')).toBeInTheDocument();
    expect(scrolledTo).toEqual([]);

    release();
    expect(await screen.findByRole('button', { name: /Fake photo/ })).toBeInTheDocument();
    await waitFor(() => expect(scrolledTo).toEqual([heading]));
    expect(heading).toHaveFocus();

    // Who reads on with the wheel leaves the focus here: the next refresh of the lists does not take them back.
    // Awaited outside act(), inside which the page never renders that its lists are loading again.
    const releaseRefresh = holdCases();
    const refreshed = queryClient.invalidateQueries();
    await waitFor(() => expect(queryClient.isFetching()).toBe(1));
    releaseRefresh();
    await refreshed;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(scrolledTo).toEqual([heading]);
  });

  it('leaves a reader alone who went on while the lists were loading', async () => {
    const scrolledTo = watchScrolling();
    useModerationHandlers();
    const release = holdCases();
    const { queryClient } = openAt('/admin/moderation#appeals');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Appeals' })).toHaveFocus());
    const filter = within(screen.getByRole('heading', { name: 'Cases' }).parentElement!).getByRole('combobox');
    act(() => filter.focus());

    release();
    expect(await screen.findByRole('button', { name: /Fake photo/ })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(scrolledTo).toEqual([]);
    expect(filter).toHaveFocus();
  });

  it.each([
    ['with the wheel', true, () => fireEvent.wheel(document.body)],
    ['with a finger', true, () => fireEvent.touchMove(document.body)],
    ['with the keys', true, () => fireEvent.keyDown(document.activeElement!, { key: 'PageDown' })],
    ['with the scrollbar', true, () => fireEvent.mouseDown(screen.getByRole('main'))],
    ['nowhere with a press on the page', false, () => fireEvent.mouseDown(screen.getByRole('heading', { name: 'Cases' }))],
    ['nowhere with a key', false, () => fireEvent.keyDown(document.activeElement!, { key: 'Shift' })],
  ])('sees whether the reader scrolled on while the lists were loading: %s', async (_how, scrolledOn, move) => {
    const scrolledTo = watchScrolling();
    useModerationHandlers();
    const release = holdCases();
    const { queryClient } = openAt('/admin/moderation#appeals');
    const heading = await screen.findByRole('heading', { name: 'Appeals' });
    await waitFor(() => expect(heading).toHaveFocus());
    move();

    release();
    expect(await screen.findByRole('button', { name: /Fake photo/ })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(scrolledTo).toEqual(scrolledOn ? [] : [heading]);
    expect(heading).toHaveFocus();
  });

  it.each(['', '#unknown', '#a"]b'])('starts at the title with "%s"', async (hash) => {
    const scrolledTo = watchScrolling();
    useModerationHandlers();
    const { queryClient } = openAt(`/admin/moderation${hash}`);

    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveFocus());
    expect(await screen.findByRole('button', { name: /Fake photo/ })).toBeInTheDocument();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(scrolledTo).toEqual([]);
  });
});
