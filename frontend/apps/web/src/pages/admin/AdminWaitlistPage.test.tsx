import { toParkioError } from '@parkio/api-client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminWaitlistPage } from './AdminWaitlistPage';

const adminList = vi.fn();
const adminSummary = vi.fn();
const exportConfirmedCsv = vi.fn();
const adminFindByAddress = vi.fn();
const adminWithdraw = vi.fn();

vi.mock('@/app/AppRuntimeContext', async () => {
  const actual = await vi.importActual<typeof import('@/app/AppRuntimeContext')>(
    '@/app/AppRuntimeContext',
  );
  return {
    ...actual,
    useParkioSdk: () => ({
      waitlistApi: {
        adminSummary,
        adminList,
        exportConfirmedCsv,
        adminFindByAddress,
        adminWithdraw,
      },
    }),
  };
});

function renderPage(path = '/admin/waitlist') {
  return renderWithProviders(
    <Routes>
      <Route path="/admin/waitlist" element={<AdminWaitlistPage />} />
    </Routes>,
    { authRoles: ['ADMIN'], initialEntries: [path] },
  );
}

describe('AdminWaitlistPage full name column', () => {
  beforeEach(() => {
    adminSummary.mockResolvedValue({ pending: 0, confirmed: 1, withdrawn: 0, total: 1 });
    adminList.mockResolvedValue({
      content: [
        {
          id: '11111111-1111-1111-1111-111111111111',
          email: 'legacy@example.test',
          fullName: null,
          status: 'CONFIRMED',
          locale: 'tr',
          source: 'parkio.dev-landing',
          createdAt: '2026-09-22T10:00:00Z',
          confirmedAt: '2026-09-22T11:00:00Z',
          withdrawnAt: null,
        },
        {
          id: '22222222-2222-2222-2222-222222222222',
          email: 'named@example.test',
          fullName: 'Ayşe Yılmaz',
          status: 'PENDING',
          locale: 'tr',
          source: 'parkio.dev-landing',
          createdAt: '2026-09-22T12:00:00Z',
          confirmedAt: null,
          withdrawnAt: null,
        },
      ],
      page: 0,
      size: 20,
      totalElements: 2,
      totalPages: 1,
    });
  });

  it('shows EN missing-name label for null fullName', async () => {
    await withLocale('en');
    renderPage();
    expect(await screen.findByText('Name not provided')).toBeInTheDocument();
    expect(screen.getByText('Ayşe Yılmaz')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Full name' })).toBeInTheDocument();
  });

  it('lets the keyboard reach the table, which scrolls sideways on a phone', async () => {
    await withLocale('en');
    renderPage();
    const box = await screen.findByRole('region', { name: 'Subscriptions' });
    expect(box).toHaveAttribute('tabindex', '0');
    expect(within(box).getByRole('table')).toBeInTheDocument();
  });

  it('shows TR missing-name label for null fullName', async () => {
    await withLocale('tr');
    renderPage();
    expect(await screen.findByText('Ad belirtilmemiş')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('columnheader', { name: 'Ad soyad' })).toBeInTheDocument());
  });
});

/** The bytes of a Blob as the browser would save them (jsdom: via FileReader). */
function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error);
    reader.readAsArrayBuffer(blob);
  });
}

describe('AdminWaitlistPage confirmed export', () => {
  beforeEach(() => {
    adminSummary.mockResolvedValue({ pending: 0, confirmed: 0, withdrawn: 0, total: 0 });
    adminList.mockResolvedValue({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
    exportConfirmedCsv.mockReset();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:export'), revokeObjectURL: vi.fn() }));
    // The download anchor would navigate, which jsdom does not implement.
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  it('exports by confirmation date and says when the export was truncated', async () => {
    exportConfirmedCsv.mockResolvedValue({ csv: 'email\n', truncated: true, matchingRows: 61234, rowLimit: 50000 });
    await withLocale('en');
    renderPage();

    fireEvent.change(await screen.findByLabelText('Confirmed from'), { target: { value: '2026-09-01T00:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Export confirmed CSV' }));

    expect(
      await screen.findByText(/Only the first 50000 of 61234 confirmed subscriptions were exported\./),
    ).toHaveAttribute('role', 'status');
    expect(exportConfirmedCsv).toHaveBeenCalledWith({
      confirmedFrom: new Date('2026-09-01T00:00').toISOString(),
      confirmedTo: undefined,
      lang: 'en',
    });
  });

  // Excel in Turkish separates columns with a semicolon: the server decides by the language asked for.
  it('asks for the file in the language of the page', async () => {
    exportConfirmedCsv.mockResolvedValue({ csv: 'email\n', truncated: false, matchingRows: 1, rowLimit: 50000 });
    await withLocale('tr');
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: /CSV/ }));

    await waitFor(() =>
      expect(exportConfirmedCsv).toHaveBeenCalledWith(expect.objectContaining({ lang: 'tr' })),
    );
  });

  it('names the code and the trace id when the export is refused', async () => {
    exportConfirmedCsv.mockRejectedValue(
      toParkioError(503, {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Backend text that is never shown.',
        traceId: 'trace-export',
        timestamp: '2026-12-09T10:00:00Z',
      }),
    );
    await withLocale('en');
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Export confirmed CSV' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('SERVICE_UNAVAILABLE');
    expect(alert).toHaveTextContent('trace-export');
    expect(alert).not.toHaveTextContent('Backend text that is never shown.');
  });

  it('saves the CSV with exactly one UTF-8 BOM', async () => {
    // Decoding the response as text drops the server's BOM; the page must put it back once.
    for (const csv of ['email\nuser@parkio.dev\n', '\uFEFFemail\nuser@parkio.dev\n']) {
      exportConfirmedCsv.mockResolvedValue({ csv, truncated: false, matchingRows: 1, rowLimit: 50000 });
      const createObjectURL = vi.fn<(blob: Blob) => string>(() => 'blob:export');
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() }));
      await withLocale('en');
      const { unmount } = renderPage();

      fireEvent.click(await screen.findByRole('button', { name: 'Export confirmed CSV' }));

      await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(1));
      const bytes = new Uint8Array(await blobBytes(createObjectURL.mock.calls[0][0]));
      expect(Array.from(bytes.slice(0, 4))).toEqual([0xef, 0xbb, 0xbf, 0x65]);
      unmount();
    }
  });

  // The file holds people's addresses: it is only for the administrator who asked for it.
  it.each([
    [
      'saves no file once somebody else has signed in',
      0,
      ({ runtime }: ReturnType<typeof renderPage>) =>
        runtime.authStore.getState().setSession('other-access-token', {
          id: '0b8f6c3a-0000-4000-8000-0000000000e2',
          email: 'second-admin@example.test',
          status: 'ACTIVE',
          roles: ['ADMIN'],
        }),
    ],
    [
      'saves no file after a sign-out',
      0,
      ({ runtime }: ReturnType<typeof renderPage>) => runtime.authStore.getState().clearSession(),
    ],
    [
      'still saves the file for an administrator who has gone on to another page',
      1,
      ({ unmount }: ReturnType<typeof renderPage>) => unmount(),
    ],
  ])('%s', async (_case, files, change) => {
    let answer!: (file: { csv: string; truncated: boolean; matchingRows: number }) => void;
    exportConfirmedCsv.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await withLocale('en');
    const page = renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Export confirmed CSV' }));
    expect(exportConfirmedCsv).toHaveBeenCalledTimes(1);

    act(() => change(page));
    await act(async () => answer({ csv: 'email\nfirst@example.test\n', truncated: false, matchingRows: 1 }));

    expect(URL.createObjectURL).toHaveBeenCalledTimes(files);
  });

  it('shows no truncation notice for a complete export', async () => {
    exportConfirmedCsv.mockResolvedValue({ csv: 'email\n', truncated: false, matchingRows: 3, rowLimit: 50000 });
    await withLocale('en');
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Export confirmed CSV' }));

    await waitFor(() => expect(exportConfirmedCsv).toHaveBeenCalled());
    expect(screen.queryByText(/Only the first/)).not.toBeInTheDocument();
  });
});

describe('AdminWaitlistPage dead ends', () => {
  beforeEach(() => {
    adminSummary.mockReset().mockResolvedValue({ pending: 0, confirmed: 0, withdrawn: 0, total: 0 });
    adminList.mockReset().mockResolvedValue({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
    exportConfirmedCsv.mockReset();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn(() => 'blob:export'), revokeObjectURL: vi.fn() }));
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
  });

  it('saves no file and says so when no confirmed subscription matches', async () => {
    exportConfirmedCsv.mockResolvedValue({ csv: '\uFEFFemail,confirmed_at\r\n', truncated: false });
    await withLocale('en');
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Export confirmed CSV' }));

    expect(await screen.findByText(/Nothing to export/)).toHaveAttribute('role', 'status');
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('sends no request for a range whose start is after its end', async () => {
    await withLocale('en');
    renderPage('/admin/waitlist?createdFrom=2026-12-09T10:00:00.000Z&createdTo=2026-12-01T10:00:00.000Z');

    expect(await screen.findByRole('alert')).toHaveTextContent('The start of the range is after its end');
    expect(adminList).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Confirmed from'), { target: { value: '2026-12-09T00:00' } });
    fireEvent.change(screen.getByLabelText('Confirmed before'), { target: { value: '2026-12-01T00:00' } });
    expect(screen.getByRole('button', { name: 'Export confirmed CSV' })).toBeDisabled();
    expect(exportConfirmedCsv).not.toHaveBeenCalled();
  });

  it('offers the last page on a page past the end', async () => {
    adminList.mockImplementation(async ({ page }: { page: number }) => ({
      content: [],
      page,
      size: 20,
      totalElements: 21,
      totalPages: 2,
    }));
    await withLocale('en');
    renderPage('/admin/waitlist?page=5');

    fireEvent.click(await screen.findByRole('button', { name: 'Go to the last page' }));

    await waitFor(() => expect(adminList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
  });

  it('keeps the keyboard on the button that leads to the last or the first page, and the rows until that one is there', async () => {
    const row = (email: string) => ({
      id: email,
      email,
      fullName: null,
      status: 'CONFIRMED',
      locale: 'en',
      source: null,
      createdAt: '2026-12-01T10:00:00Z',
      confirmedAt: '2026-12-01T11:00:00Z',
      withdrawnAt: null,
    });
    let answer!: (page: unknown) => void;
    adminList.mockImplementation(({ page }: { page: number }) =>
      page === 0
        ? Promise.resolve({ content: [row('first@example.test')], page, size: 20, totalElements: 21, totalPages: 2 })
        : new Promise((resolve) => (answer = resolve)),
    );
    renderPage();
    expect(await screen.findByText('first@example.test')).toBeInTheDocument();
    const next = screen.getByRole('button', { name: 'Next' });
    const previous = screen.getByRole('button', { name: 'Previous' });
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    next.focus();

    fireEvent.click(next);
    await waitFor(() => expect(adminList).toHaveBeenLastCalledWith(expect.objectContaining({ page: 1 })));
    expect(screen.getByText('first@example.test')).toBeInTheDocument();
    expect(screen.getByText(/^Page 1 of 2/)).toBeInTheDocument();
    await act(async () => answer({ content: [row('last@example.test')], page: 1, size: 20, totalElements: 21, totalPages: 2 }));

    expect(await screen.findByText('last@example.test')).toBeInTheDocument();
    expect(screen.getByText(/^Page 2 of 2/)).toBeInTheDocument();
    expect(next).toHaveAttribute('aria-disabled', 'true');
    expect(next).toHaveFocus();
    const asked = adminList.mock.calls.length;
    fireEvent.click(next);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(adminList).toHaveBeenCalledTimes(asked);

    previous.focus();
    fireEvent.click(previous);
    expect(await screen.findByText('first@example.test')).toBeInTheDocument();
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(previous).toHaveFocus();
  });

  it('does not say that nothing matches before the next search has been answered', async () => {
    let answer!: () => void;
    adminList.mockImplementation(({ status }: { status?: string }) =>
      status === 'CONFIRMED'
        ? new Promise((resolve) => (answer = () => resolve({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 })))
        : Promise.resolve({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }),
    );
    renderPage();
    expect(await screen.findByText('No subscriptions match')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Status'), { target: { value: 'CONFIRMED' } });
    expect(await screen.findByRole('status', { name: 'Loading…' })).toBeInTheDocument();
    expect(screen.queryByText('No subscriptions match')).not.toBeInTheDocument();

    await act(async () => answer());
    expect(await screen.findByText('No subscriptions match')).toBeInTheDocument();
  });

  it('asks again from a failed list', async () => {
    adminList.mockRejectedValueOnce(new Error('offline'));
    await withLocale('en');
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('No subscriptions match')).toBeInTheDocument();
    expect(adminList).toHaveBeenCalledTimes(2);
  });
});

describe('AdminWaitlistPage taking someone off the list', () => {
  const ENTRY = {
    id: '33333333-3333-4333-8333-333333333333',
    email: 'leaving.person@example.test',
    fullName: 'Leaving Person',
    status: 'CONFIRMED',
    locale: 'en',
    source: 'parkio.dev-landing',
    createdAt: '2026-12-01T10:00:00Z',
    confirmedAt: '2026-12-01T11:00:00Z',
    withdrawnAt: null,
  };
  const refusal = (status: number, code: string) =>
    toParkioError(status, {
      code,
      message: 'Backend text that is never shown.',
      traceId: 'trace-removal',
      timestamp: '2026-12-24T10:00:00Z',
    });

  /** The card's own part of the page: the table below it can hold the same address. */
  const card = () => screen.getByRole('heading', { name: 'Take someone off the list' }).closest('div')!;

  async function find(address: string) {
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: address } });
    fireEvent.click(screen.getByRole('button', { name: 'Find' }));
  }

  async function openConfirmation() {
    await find(ENTRY.email);
    const remove = await screen.findByRole('button', { name: 'Take off the list' });
    remove.focus();
    fireEvent.click(remove);
    return screen.getByRole('dialog', { name: 'Take this person off the list?' });
  }

  beforeEach(async () => {
    adminSummary.mockReset().mockResolvedValue({ pending: 0, confirmed: 1, withdrawn: 0, total: 1 });
    adminList.mockReset().mockResolvedValue({ content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 });
    adminFindByAddress.mockReset().mockResolvedValue(ENTRY);
    adminWithdraw.mockReset().mockResolvedValue(undefined);
    await withLocale('en');
  });

  it('finds the entry by its address and takes it off after a confirmation', async () => {
    const { runtime } = renderPage('/admin/waitlist?status=PENDING');
    await waitFor(() => expect(adminList).toHaveBeenCalledTimes(1));

    const dialog = await openConfirmation();

    expect(adminFindByAddress).toHaveBeenCalledExactlyOnceWith(ENTRY.email);
    expect(within(card()).getByText('Leaving Person')).toBeInTheDocument();
    expect(within(card()).getByText('Confirmed')).toBeInTheDocument();
    // What cannot be undone is said before it happens, for this address.
    expect(dialog).toHaveAccessibleDescription(/leaving\.person@example\.test .*cannot be restored/);
    expect(adminWithdraw).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Take off the list' }));

    const done = await screen.findByText(/^Taken off the list\./);
    expect(adminWithdraw).toHaveBeenCalledExactlyOnceWith(ENTRY.id);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(done.closest('[tabindex="-1"]')).toHaveFocus());
    // Nothing of the person stays on the page, and the counts and the table are read again.
    expect(document.body).not.toHaveTextContent(ENTRY.email);
    expect(screen.getByLabelText('Email address')).toHaveValue('');
    await waitFor(() => expect(adminList).toHaveBeenCalledTimes(2));
    expect(adminSummary).toHaveBeenCalledTimes(2);
    // The address is in no link that a browser would keep.
    expect(runtime.router.state.location.search).toBe('?status=PENDING');

    await find('next.person@example.test');
    expect(screen.queryByText(/^Taken off the list\./)).not.toBeInTheDocument();
  });

  it('sends nothing when the confirmation is cancelled', async () => {
    renderPage();
    const dialog = await openConfirmation();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(adminWithdraw).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Take off the list' })).toHaveFocus();
  });

  it('says that nobody has the address, and why someone who left is not found', async () => {
    adminFindByAddress.mockResolvedValue(null);
    renderPage();

    await find('  nobody@example.test ');

    const answer = await screen.findByText(/^Nobody on the list has the address nobody@example\.test\./);
    expect(answer).toHaveTextContent('their address was deleted');
    expect(answer.closest('[aria-live="polite"]')).not.toBeNull();
    expect(adminFindByAddress).toHaveBeenCalledExactlyOnceWith('nobody@example.test');
    expect(screen.queryByRole('button', { name: 'Take off the list' })).not.toBeInTheDocument();
  });

  it('asks nothing for something that is not an address', async () => {
    renderPage();
    await find(ENTRY.email);
    await screen.findByRole('button', { name: 'Take off the list' });

    await find('leaving.person');

    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email');
    expect(screen.getByLabelText(/^Email address/)).toHaveAttribute('aria-invalid', 'true');
    expect(adminFindByAddress).toHaveBeenCalledExactlyOnceWith(ENTRY.email);
    // The entry of the search before does not stay as the answer to this one.
    expect(screen.queryByRole('button', { name: 'Take off the list' })).not.toBeInTheDocument();
  });

  it('keeps the keyboard on the button while it searches', async () => {
    let answer: (entry: unknown) => void = () => undefined;
    adminFindByAddress.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderPage();
    fireEvent.change(await screen.findByLabelText('Email address'), { target: { value: ENTRY.email } });
    const button = screen.getByRole('button', { name: 'Find' });
    button.focus();
    fireEvent.click(button);

    const searching = await screen.findByRole('button', { name: 'Searching…' });
    fireEvent.click(searching);
    expect(searching).toHaveFocus();
    expect(searching).toBeEnabled();

    answer(ENTRY);
    expect(await screen.findByRole('button', { name: 'Find' })).toHaveFocus();
    // Counted at the end: a second search would start only after the press.
    expect(adminFindByAddress).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, 'WAITLIST_ENTRY_ALREADY_WITHDRAWN', 'This entry has already left the list.'],
    [404, 'WAITLIST_ENTRY_NOT_FOUND', 'There is no such entry on the waitlist.'],
  ])('shows the list as it is now when the entry has gone meanwhile (%i)', async (status, code, text) => {
    adminWithdraw.mockRejectedValue(refusal(status, code));
    renderPage();
    await waitFor(() => expect(adminList).toHaveBeenCalledTimes(1));
    const dialog = await openConfirmation();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Take off the list' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(text);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Take off the list' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Taken off the list\./)).not.toBeInTheDocument();
    await waitFor(() => expect(alert.closest('[tabindex="-1"]')).toHaveFocus());
    await waitFor(() => expect(adminList).toHaveBeenCalledTimes(2));
  });

  it('keeps the question open after a failure, and sends it again', async () => {
    let fail: (error: unknown) => void = () => undefined;
    adminWithdraw.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    renderPage();
    const dialog = await openConfirmation();
    const confirm = within(dialog).getByRole('button', { name: 'Take off the list' });

    fireEvent.click(confirm);
    // Like a request, it fails after the page has shown that it waits.
    await waitFor(() => expect(confirm).toHaveAttribute('aria-busy', 'true'));
    fail(refusal(503, 'SERVICE_UNAVAILABLE'));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('trace-removal');
    fireEvent.click(confirm);
    expect(await screen.findByText(/^Taken off the list\./)).toBeInTheDocument();
    expect(adminWithdraw).toHaveBeenCalledTimes(2);
  });

  it('asks again later without the failure of the last time', async () => {
    adminWithdraw.mockRejectedValueOnce(refusal(503, 'SERVICE_UNAVAILABLE'));
    renderPage();
    const dialog = await openConfirmation();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take off the list' }));
    await within(dialog).findByRole('alert');

    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Take off the list' }));

    expect(within(screen.getByRole('dialog')).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('waits for the answer with both buttons locked, and with the keyboard on the pressed one', async () => {
    let answer: (result: unknown) => void = () => undefined;
    adminWithdraw.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    renderPage();
    const dialog = await openConfirmation();
    const confirm = within(dialog).getByRole('button', { name: 'Take off the list' });
    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });

    confirm.focus();
    fireEvent.click(confirm);

    await waitFor(() => expect(confirm).toHaveAttribute('aria-disabled', 'true'));
    expect(confirm).toHaveAttribute('aria-busy', 'true');
    expect(cancel).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveFocus();
    fireEvent.click(cancel);
    fireEvent.click(confirm);
    expect(dialog).toBeInTheDocument();
    answer({ status: 'withdrawn' });
    expect(await screen.findByText(/^Taken off the list\./)).toBeInTheDocument();
    expect(adminWithdraw).toHaveBeenCalledTimes(1);
  });

  it('names the failure of a search and offers no removal from the search before', async () => {
    renderPage();
    await find(ENTRY.email);
    await screen.findByRole('button', { name: 'Take off the list' });

    adminFindByAddress.mockRejectedValue(refusal(503, 'SERVICE_UNAVAILABLE'));
    await find('other.person@example.test');

    expect(await screen.findByRole('alert')).toHaveTextContent('SERVICE_UNAVAILABLE');
    expect(screen.queryByRole('button', { name: 'Take off the list' })).not.toBeInTheDocument();
  });

  it('speaks Turkish', async () => {
    await withLocale('tr');
    renderPage();
    fireEvent.change(await screen.findByLabelText('E-posta adresi'), { target: { value: ENTRY.email } });
    fireEvent.click(screen.getByRole('button', { name: 'Bul' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Listeden çıkar' }));

    const dialog = screen.getByRole('dialog', { name: 'Bu kişi listeden çıkarılsın mı?' });
    expect(dialog).toHaveAccessibleDescription(/geri getirilemez/);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Listeden çıkar' }));

    expect(await screen.findByText(/^Listeden çıkarıldı\./)).toBeInTheDocument();
  });
});
