import { toParkioError } from '@parkio/api-client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminWaitlistPage } from './AdminWaitlistPage';

const adminList = vi.fn();
const adminSummary = vi.fn();
const exportConfirmedCsv = vi.fn();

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

  it('asks again from a failed list', async () => {
    adminList.mockRejectedValueOnce(new Error('offline'));
    await withLocale('en');
    renderPage();

    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('No subscriptions match')).toBeInTheDocument();
    expect(adminList).toHaveBeenCalledTimes(2);
  });
});
