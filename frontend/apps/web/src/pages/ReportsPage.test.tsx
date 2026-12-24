import type { AppNotification, CaseAboutMe, ModerationReport } from '@parkio/types';
import { http, HttpResponse } from 'msw';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router-dom';
import { describe, expect, it, onTestFinished } from 'vitest';
import { focusPageContent } from '@/components/routeFocus';
import { reportsKeys } from '@/data/keys';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { NotificationsPage } from './NotificationsPage';
import { ReportsPage } from './ReportsPage';
import { failNextRead, pressRetry } from '@/test/failedRead';

const SPOT_ID = '0b8f6c3a-0000-0000-0000-0000000000s1';
const CASE_ID = '0b8f6c3a-0000-0000-0000-0000000000c1';
const DECISION_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d1';
const APPEALED_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d2';
const SPOT_DECISION_CASE_ID = '0b8f6c3a-0000-4000-8000-0000000000d3';
const OWN_SPOT_ID = '0b8f6c3a-0000-4000-8000-0000000000s2';
const REPORTED_USER_ID = '0b8f6c3a-0000-4000-8000-0000000000u2';

const report: ModerationReport = {
  id: '0b8f6c3a-0000-0000-0000-0000000000r1',
  reporterUserId: '0b8f6c3a-0000-0000-0000-0000000000u1',
  targetType: 'PARKING_SPOT',
  targetId: SPOT_ID,
  reason: 'FAKE_PHOTO',
  description: 'Photo looks staged',
  caseId: CASE_ID,
  createdAt: '2026-06-13T10:00:00Z',
};

const appealableDecision: CaseAboutMe = {
  id: DECISION_CASE_ID,
  reason: 'SPAM_BEHAVIOR',
  resolutionAction: 'DEDUCT_POINTS',
  resolvedAt: '2026-06-13T11:00:00Z',
  appealable: true,
  appealStatus: null,
};

const appealedDecision: CaseAboutMe = {
  id: APPEALED_CASE_ID,
  reason: 'ABUSE_REPORT',
  resolutionAction: 'REDUCE_TRUST',
  resolvedAt: '2026-06-12T11:00:00Z',
  appealable: false,
  appealStatus: 'OPEN',
};

const spotDecision: CaseAboutMe = {
  id: SPOT_DECISION_CASE_ID,
  reason: 'WRONG_LOCATION',
  resolutionAction: 'REJECT',
  resolvedAt: '2026-06-14T11:00:00Z',
  appealable: true,
  appealStatus: null,
  targetType: 'PARKING_SPOT',
  spotId: OWN_SPOT_ID,
  appealDeadline: '2099-01-15T12:00:00Z',
};

function useReportsHandlers(reports: ModerationReport[], cases: CaseAboutMe[] = []) {
  const appeals: unknown[] = [];
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/moderation/reports/me`, () => HttpResponse.json(reports)),
    http.get(`${API_BASE}/moderation/cases/me`, () => HttpResponse.json(cases)),
    http.post(`${API_BASE}/moderation/appeals`, async ({ request }) => {
      const body = (await request.json()) as { caseId: string; note: string | null };
      appeals.push(body);
      return HttpResponse.json(
        {
          id: '0b8f6c3a-0000-4000-8000-0000000000a1',
          appealUserId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
          caseId: body.caseId,
          note: body.note,
          status: 'OPEN',
          resolverModeratorId: null,
          resolutionNote: null,
          createdAt: '2026-06-13T12:00:00Z',
          resolvedAt: null,
        },
        { status: 201 },
      );
    }),
  );
  return { appeals };
}

describe('ReportsPage', () => {
  it('renders a submitted report with its case and target link', async () => {
    useReportsHandlers([report]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/reports'],
    });

    expect(await screen.findByText('Fake photo')).toBeInTheDocument();
    expect(screen.getByText('Case opened')).toBeInTheDocument();
    // The target is a link to the reported spot, named in words, never by its raw id (#810).
    expect(screen.getByRole('link', { name: 'The spot you reported' })).toHaveAttribute(
      'href',
      `/spots/${SPOT_ID}`,
    );
    expect(screen.queryByText(SPOT_ID)).not.toBeInTheDocument();
  });

  it.each([
    ['a closed case', { caseState: 'CLOSED' }, 'Case closed', 'Vaka kapandı'],
    ['an open case', { caseState: 'OPEN' }, 'Case opened', 'Vaka açıldı'],
    ['a state this build does not know', { caseState: 'REOPENED' }, 'Case opened', 'Vaka açıldı'],
    ['an older server that sends no state', {}, 'Case opened', 'Vaka açıldı'],
    ['no case', { caseId: null, caseState: null }, 'Recorded', 'Kaydedildi'],
  ] as const)('labels a report by its case: %s', async (_name, fields, en, tr) => {
    useReportsHandlers([{ ...report, ...fields }]);
    const labels = ['Case closed', 'Case opened', 'Recorded', 'Vaka kapandı', 'Vaka açıldı', 'Kaydedildi'];
    const shown = () => labels.filter((label) => screen.queryByText(label) !== null);
    const { unmount } = renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });
    await waitFor(() => expect(shown()).toEqual([en]));
    unmount();

    await withLocale('tr');
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });
    await waitFor(() => expect(shown()).toEqual([tr]));
  });

  it('does not show the raw id of a reported user', async () => {
    useReportsHandlers([{ ...report, targetType: 'USER', targetId: REPORTED_USER_ID, caseId: null }]);
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    expect(await screen.findByText('Fake photo')).toBeInTheDocument();
    expect(screen.queryByText(REPORTED_USER_ID)).not.toBeInTheDocument();
  });

  it('asks for a decision before it shows the appeal form', async () => {
    useReportsHandlers([]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/reports'],
    });

    expect(await screen.findByText('No decisions about you')).toBeInTheDocument();
    // Decisions about shared spots are listed and can be appealed too.
    expect(
      screen.getByText(
        'If a moderation decision is made about your account or a spot you shared, it appears here and you can appeal it from here.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/cannot be appealed/)).not.toBeInTheDocument();
    expect(await screen.findByText('No reports yet')).toBeInTheDocument();
    expect(
      screen.getByText('To appeal, choose a decision from “Decisions about you”.'),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Case id')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit appeal' })).not.toBeInTheDocument();
  });

  it('lists the decisions about the user and offers an appeal only where one is possible', async () => {
    useReportsHandlers([], [appealableDecision, appealedDecision]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/reports'],
    });

    const appealable = (await screen.findByText('Points were deducted')).closest('li')!;
    expect(within(appealable).getByText(DECISION_CASE_ID)).toBeInTheDocument();
    expect(within(appealable).getByRole('button', { name: 'Appeal this decision' })).toBeInTheDocument();

    const appealed = screen.getByText('Your trust score was reduced').closest('li')!;
    expect(within(appealed).getByText('Your appeal is being reviewed')).toBeInTheDocument();
    // The person a decision is about reads its reason in their own terms.
    expect(within(appealed).getByText('Misuse of the service')).toBeInTheDocument();
    expect(within(appealed).queryByRole('button', { name: 'Appeal this decision' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Appeal this decision' })).toHaveLength(1);
  });

  it('opens the appeal form with the case filled in and submits the appeal', async () => {
    const user = userEvent.setup();
    const { appeals } = useReportsHandlers([], [appealableDecision]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/reports'],
    });

    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));

    const caseField = screen.getByLabelText('Case id');
    expect(caseField).toHaveValue(DECISION_CASE_ID);
    expect(caseField).toHaveAttribute('readonly');
    await user.type(
      screen.getByLabelText('Why should this decision be reconsidered? (optional)'),
      'I did not spam',
    );
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    await waitFor(() =>
      expect(appeals).toEqual([{ caseId: DECISION_CASE_ID, note: 'I did not spam' }]),
    );
    expect(await screen.findByText('Appeal submitted —')).toBeInTheDocument();
  });

  it('lists a decision about a shared spot with its deadline, its spot and an appeal', async () => {
    const user = userEvent.setup();
    const { appeals } = useReportsHandlers([], [spotDecision]);
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    const item = (await screen.findByText('A spot you shared was rejected')).closest('li')!;
    expect(within(item).getByText('Wrong location')).toBeInTheDocument();
    expect(within(item).getByText(/^Appeal by .*2099/)).toBeInTheDocument();
    expect(within(item).getByRole('link', { name: 'View spot' })).toHaveAttribute(
      'href',
      `/spots/${OWN_SPOT_ID}`,
    );
    await user.click(within(item).getByRole('button', { name: 'Appeal this decision' }));
    expect(screen.getByLabelText('Case id')).toHaveValue(SPOT_DECISION_CASE_ID);
    await user.type(
      screen.getByLabelText('Why should this decision be reconsidered? (optional)'),
      'The spot is where the pin is',
    );
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    await waitFor(() =>
      expect(appeals).toEqual([{ caseId: SPOT_DECISION_CASE_ID, note: 'The spot is where the pin is' }]),
    );
  });

  it('explains a refused appeal for a decision whose appeal period ended', async () => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision]);
    server.use(
      http.post(`${API_BASE}/moderation/appeals`, () =>
        HttpResponse.json(
          apiErrorBody('CASE_NOT_APPEALABLE', 'This decision can no longer be appealed.'),
          { status: 409 },
        ),
      ),
    );
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await user.click(screen.getByRole('button', { name: 'Send without a note' }));

    expect(
      await screen.findByText('This decision can no longer be appealed; the appeal period may have ended.'),
    ).toBeInTheDocument();
  });

  it('limits the appeal note to what the server stores and shows the count', async () => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision]);
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));
    const note = screen.getByLabelText('Why should this decision be reconsidered? (optional)');
    expect(note).toHaveAttribute('maxLength', '1000');
    expect(note).toHaveAccessibleDescription('0/1000 characters');
    await user.type(note, 'Not mine');
    expect(screen.getByText('8/1000 characters')).toBeInTheDocument();
  });

  it('ties a refused appeal note to its field and announces it', async () => {
    const user = userEvent.setup();
    const sent: unknown[] = [];
    useReportsHandlers([], [appealableDecision]);
    server.use(
      http.post(`${API_BASE}/moderation/appeals`, async ({ request }) => {
        sent.push(await request.json());
        return HttpResponse.json({}, { status: 201 });
      }),
    );
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));
    const note = screen.getByLabelText('Why should this decision be reconsidered? (optional)');
    // The maxLength attribute stops typing; a script or an old browser can still set a longer value.
    fireEvent.change(note, { target: { value: 'a'.repeat(1001) } });
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));

    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent('Appeal note: at most 1000 characters.');
    expect(note).toHaveAttribute('aria-invalid', 'true');
    expect(note).toHaveAccessibleDescription(expect.stringContaining('Appeal note: at most 1000 characters.'));
    expect(sent).toEqual([]);
  });

  it('does not call an unrelated conflict "not resolved yet"', async () => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision]);
    server.use(
      http.post(`${API_BASE}/moderation/appeals`, () =>
        HttpResponse.json(apiErrorBody('CONFLICT', 'Conflict.'), { status: 409 }),
      ),
    );
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    await user.click(await screen.findByRole('button', { name: 'Appeal this decision' }));
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await user.click(screen.getByRole('button', { name: 'Send without a note' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(/has not been resolved yet/)).not.toBeInTheDocument();
  });

  it.each([
    ['chosen in the list', '/reports'],
    ['opened from a notification', `/reports?caseId=${DECISION_CASE_ID}`],
  ])('refreshes the decisions after an appeal that was already filed elsewhere, %s', async (_name, address) => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision]);
    let casesCalls = 0;
    let appeals = 0;
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () => {
        casesCalls += 1;
        return HttpResponse.json(
          casesCalls === 1 ? [appealableDecision] : [{ ...appealableDecision, appealable: false, appealStatus: 'OPEN' }],
        );
      }),
      http.post(`${API_BASE}/moderation/appeals`, () => {
        appeals += 1;
        return HttpResponse.json(apiErrorBody('DUPLICATE_APPEAL', 'Already appealed.'), { status: 409 });
      }),
    );
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: [address] });

    const appeal = await screen.findByRole('button', { name: 'Appeal this decision' });
    if (address === '/reports') await user.click(appeal);
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await user.click(screen.getByRole('button', { name: 'Send without a note' }));

    expect(await screen.findByText('You have already appealed this case.')).toBeInTheDocument();
    expect(await screen.findByText('Your appeal is being reviewed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Appeal this decision' })).not.toBeInTheDocument();
    // The form is over: it keeps the keyboard and the note, and sends nothing more.
    const submit = screen.getByRole('button', { name: 'Submit appeal' });
    expect(submit).toHaveFocus();
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByLabelText('Why should this decision be reconsidered? (optional)')).toHaveAttribute('readonly');
    await user.click(submit);
    expect(appeals).toBe(1);
    expect(screen.queryByText('Could not submit appeal.')).not.toBeInTheDocument();
  });

  it('keeps a note typed for the decision of a notification when it can no longer be appealed', async () => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision]);
    const { queryClient } = renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: [`/reports?caseId=${DECISION_CASE_ID}`],
    });
    await user.type(await screen.findByRole('textbox', { name: /reconsidered/ }), 'It was my spot.');

    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () =>
        HttpResponse.json([{ ...appealableDecision, appealable: false }]),
      ),
    );
    await act(() => queryClient.invalidateQueries({ queryKey: reportsKeys.casesAboutMe() }));

    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Appeal this decision' })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole('textbox', { name: /reconsidered/ })).toHaveValue('It was my spot.');
  });

  it.each([
    ['chosen in the list', '/reports'],
    ['opened from a notification', `/reports?caseId=${DECISION_CASE_ID}`],
  ])('brings the appeal of a decision %s into view and to the keyboard, and its result too', async (_name, address) => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this);
    };
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
    const user = userEvent.setup();
    useReportsHandlers([report], [appealedDecision, appealableDecision]);
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: [address] });

    const appeal = await screen.findByRole('button', { name: 'Appeal this decision' });
    await screen.findByText('Fake photo');
    if (address === '/reports') {
      expect(scrolled).toEqual([]);
      await user.click(appeal);
    }
    const card = screen.getByRole('region', { name: 'Appeal a moderation decision' });
    await waitFor(() => expect(card).toHaveFocus());
    // Twice when the reports came after the decision.
    expect(new Set(scrolled)).toEqual(new Set([card]));

    // Pressed again after scrolling back up.
    scrolled.length = 0;
    await user.click(appeal);
    expect(card).toHaveFocus();
    expect(scrolled).toEqual([card]);

    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    await user.click(screen.getByRole('button', { name: 'Send without a note' }));
    expect(await screen.findByText(/Appeal submitted/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit appeal' })).not.toBeInTheDocument();
    expect(card).toHaveFocus();
  });

  /** Records what is scrolled to, and holds the answer to `path` back until it is let go. */
  function holdRead(path: string, answer: object[]) {
    const scrolled: Element[] = [];
    const blocks: unknown[] = [];
    Element.prototype.scrollIntoView = function (this: Element, options) {
      scrolled.push(this);
      blocks.push(typeof options === 'object' ? options.block : options);
    };
    onTestFinished(() => {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    });
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${API_BASE}${path}`, async () => {
        await held;
        return HttpResponse.json(answer);
      }),
    );
    return { scrolled, blocks, release };
  }

  it.each([
    ['another control', 'link'],
    ['where the opening of the page has put it', 'heading'],
  ] as const)('opens the appeal of a notification late while the focus is on %s', async (_where, role) => {
    useReportsHandlers([report]);
    const { scrolled, release } = holdRead('/moderation/cases/me', [appealableDecision]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: [`/reports?caseId=${DECISION_CASE_ID}`],
    });
    await screen.findByText('Fake photo');
    const link = screen.getAllByRole('link')[0]!;
    if (role === 'link') link.focus();
    else act(() => focusPageContent());
    release();

    expect(await screen.findByLabelText('Case id')).toHaveValue(DECISION_CASE_ID);
    const card = screen.getByRole('region', { name: 'Appeal a moderation decision' });
    expect(role === 'link' ? link : card).toHaveFocus();
    expect(scrolled).toEqual(role === 'link' ? [] : [card]);
  });

  it.each([
    ['comes back to the appeal', 'card'],
    ['comes back to the note the user has gone on to', 'note'],
    ['stays where the user has gone', 'list'],
  ])('%s when the reports above it arrive last', async (_what, focused) => {
    useReportsHandlers([], [appealableDecision]);
    const { scrolled, blocks, release } = holdRead('/moderation/reports/me', [report]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: [`/reports?caseId=${DECISION_CASE_ID}`],
    });
    const card = screen.getByRole('region', { name: 'Appeal a moderation decision' });
    await waitFor(() => expect(card).toHaveFocus());
    expect(scrolled).toEqual([card]);

    const note = screen.getByLabelText(/Why should this decision be reconsidered/);
    if (focused === 'note') note.focus();
    if (focused === 'list') screen.getByRole('button', { name: 'Appeal this decision' }).focus();
    release();
    await screen.findByText('Fake photo');
    expect(scrolled.slice(1)).toEqual({ card: [card], note: [note], list: [] }[focused]);
    expect(blocks.slice(1)).toEqual({ card: ['start'], note: ['nearest'], list: [] }[focused]);
  });

  it('follows the address to the decision of the next notification, once', async () => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision, spotDecision]);
    const { router } = renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: [`/reports?caseId=${DECISION_CASE_ID}`],
    });
    expect(await screen.findByLabelText('Case id')).toHaveValue(DECISION_CASE_ID);

    await act(() => router.navigate(`/reports?caseId=${SPOT_DECISION_CASE_ID}`));
    expect(await screen.findByLabelText('Case id')).toHaveValue(SPOT_DECISION_CASE_ID);

    // The address stays; what the user picks counts from here on.
    await user.click(screen.getAllByRole('button', { name: 'Appeal this decision' })[0]!);
    expect(await screen.findByLabelText('Case id')).toHaveValue(DECISION_CASE_ID);
  });

  it('does not show the last appeal as submitted under the decision of the next notification', async () => {
    const user = userEvent.setup();
    useReportsHandlers([], [appealableDecision, spotDecision]);
    const { router } = renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: [`/reports?caseId=${DECISION_CASE_ID}`],
    });
    await user.click(await screen.findByRole('button', { name: 'Submit appeal' }));
    await user.click(screen.getByRole('button', { name: 'Send without a note' }));
    expect(await screen.findByText(/Appeal submitted/)).toBeInTheDocument();

    await act(() => router.navigate(`/reports?caseId=${SPOT_DECISION_CASE_ID}`));
    expect(await screen.findByLabelText('Case id')).toHaveValue(SPOT_DECISION_CASE_ID);
    expect(screen.queryByText(/Appeal submitted/)).not.toBeInTheDocument();
  });

  it('opens no form for the decision of a notification that cannot be appealed', async () => {
    useReportsHandlers([], [appealedDecision, appealableDecision]);
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: [`/reports?caseId=${appealedDecision.id}`],
    });

    expect(await screen.findByRole('button', { name: 'Appeal this decision' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Submit appeal' })).not.toBeInTheDocument();
  });

  it.each([
    ['the appeal a notification led to', `/reports?caseId=${DECISION_CASE_ID}`, 'region', 'Appeal a moderation decision'],
    ['the heading otherwise', '/reports', 'heading', 'My reports'],
  ])('gives the focus of a page change to %s', async (_name, address, role, name) => {
    useReportsHandlers([], [appealableDecision]);
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: [address] });
    await screen.findByRole('button', { name: 'Appeal this decision' });
    (document.activeElement as HTMLElement | null)?.blur();

    focusPageContent();

    expect(screen.getByRole(role, { name })).toHaveFocus();
  });

  it('shows the error of the decisions list instead of an empty state', async () => {
    useReportsHandlers([]);
    server.use(
      http.get(`${API_BASE}/moderation/cases/me`, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'boom'), { status: 500 }),
      ),
    );
    renderWithProviders(<ReportsPage />, {
      authRoles: ['USER'],
      initialEntries: ['/reports'],
    });

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(await screen.findByText('No reports yet')).toBeInTheDocument();
    expect(screen.queryByText('No decisions about you')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Appeal this decision' })).not.toBeInTheDocument();
  });
});

describe('from a sanction notification to a submitted appeal', () => {
  const decisionNotification: AppNotification = {
    id: 'n-decision',
    type: 'SYSTEM',
    channel: 'IN_APP',
    title: 'Update',
    body: 'A moderation case about your account was resolved.',
    metadata: {
      messageKey: 'moderationCaseResolved',
      caseId: DECISION_CASE_ID,
      deeplink: '/reports',
    },
    status: 'SENT',
    createdAt: '2026-06-13T11:00:00Z',
    readAt: null,
  };

  it('opens the appeal form of the notified case and files the appeal', async () => {
    const user = userEvent.setup();
    const { appeals } = useReportsHandlers([], [appealedDecision, appealableDecision]);
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([decisionNotification])),
      http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 1 })),
    );
    const { router } = renderWithProviders(
      <Routes>
        <Route path="/notifications" element={<NotificationsPage />} />
        <Route path="/reports" element={<ReportsPage />} />
      </Routes>,
      { authRoles: ['USER'], initialEntries: ['/notifications'] },
    );

    await user.click(await screen.findByRole('button', { name: 'View the decision' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/reports'));
    expect(router.state.location.search).toBe(`?caseId=${DECISION_CASE_ID}`);
    expect(await screen.findByLabelText('Case id')).toHaveValue(DECISION_CASE_ID);
    await user.click(screen.getByRole('button', { name: 'Submit appeal' }));
    // An appeal without a note is sent only once the user confirms it.
    expect(appeals).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Send without a note' }));

    await waitFor(() => expect(appeals).toEqual([{ caseId: DECISION_CASE_ID, note: null }]));
  });

  it('offers no appeal from a notification that names no case', async () => {
    useReportsHandlers([]);
    server.use(
      http.get(`${API_BASE}/notifications/me`, () =>
        HttpResponse.json([
          {
            ...decisionNotification,
            metadata: { messageKey: 'moderationCaseResolved', deeplink: '/reports' },
          },
        ]),
      ),
      http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 1 })),
    );
    renderWithProviders(
      <Routes>
        <Route path="/notifications" element={<NotificationsPage />} />
      </Routes>,
      { authRoles: ['USER'], initialEntries: ['/notifications'] },
    );

    expect(await screen.findByText('The review of your account is over')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View the decision' })).not.toBeInTheDocument();
  });
});

describe('ReportsPage after a failed read (E2E-WE-41)', () => {
  it.each([
    ['/moderation/reports/me', 'Fake photo'],
    ['/moderation/cases/me', 'No decisions about you'],
  ])('offers a retry for %s that refetches it', async (path, shown) => {
    useReportsHandlers([report]);
    failNextRead(path);
    renderWithProviders(<ReportsPage />, { authRoles: ['USER'], initialEntries: ['/reports'] });

    await pressRetry();
    expect(await screen.findByText(shown)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
