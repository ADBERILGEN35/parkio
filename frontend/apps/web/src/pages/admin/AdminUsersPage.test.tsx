import type { AdminPage, AdminUserSummary } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { AdminUsersPage } from './AdminUsersPage';

const ERASED_USER: AdminUserSummary = {
  id: '22222222-0000-0000-0000-000000000009',
  email: 'erased-22222222-0000-0000-0000-000000000009@invalid.localhost',
  status: 'ERASED',
  emailVerified: false,
  roles: ['USER'],
  createdAt: '2026-11-20T09:00:00Z',
  activeSessionCount: 0,
};

const ERASING_USER: AdminUserSummary = {
  ...ERASED_USER,
  id: '22222222-0000-0000-0000-000000000010',
  email: 'leaving@example.test',
  status: 'ERASURE_IN_PROGRESS',
};

function page(content: AdminUserSummary[]): AdminPage<AdminUserSummary> {
  return { content, page: 0, size: 20, totalElements: content.length, totalPages: 1 };
}

/** Answers the user list and records the `status` filter of each request. */
function useUserListHandler(content: AdminUserSummary[]) {
  const statusFilters: Array<string | null> = [];
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/admin/users`, ({ request }) => {
      statusFilters.push(new URL(request.url).searchParams.get('status'));
      return HttpResponse.json(page(content));
    }),
  );
  return statusFilters;
}

function renderPage() {
  return renderWithProviders(<AdminUsersPage />, {
    authRoles: ['ADMIN'],
    initialEntries: ['/admin/users'],
  });
}

// #809: erased accounts showed the raw key `status.ERASED`, and the filter could not select them.
describe('AdminUsersPage account status', () => {
  it('labels erased and erasing accounts in English, never with a raw key', async () => {
    useUserListHandler([ERASED_USER, ERASING_USER]);
    renderPage();

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Deleted')).toBeInTheDocument();
    expect(within(table).getByText('Deletion in progress')).toBeInTheDocument();
    expect(within(table).queryByText(/status\./)).not.toBeInTheDocument();
  });

  it('labels erased and erasing accounts in Turkish', async () => {
    await withLocale('tr');
    useUserListHandler([ERASED_USER, ERASING_USER]);
    renderPage();

    const table = await screen.findByRole('table');
    expect(within(table).getByText('Silindi')).toBeInTheDocument();
    expect(within(table).getByText('Siliniyor')).toBeInTheDocument();
    expect(within(table).queryByText(/status\./)).not.toBeInTheDocument();
  });

  it('filters the list by the erased status', async () => {
    const statusFilters = useUserListHandler([ERASED_USER]);
    renderPage();
    const user = userEvent.setup();
    await screen.findByRole('table');

    const filter = screen.getByRole('combobox', { name: /^Status/ });
    expect(within(filter).getByRole('option', { name: 'Deleted' })).toHaveValue('ERASED');
    expect(within(filter).getByRole('option', { name: 'Deletion in progress' })).toHaveValue(
      'ERASURE_IN_PROGRESS',
    );
    await user.selectOptions(filter, 'ERASED');

    await waitFor(() => expect(statusFilters.at(-1)).toBe('ERASED'));
  });
});

// auth-service matches the search text against e-mail addresses only.
describe('AdminUsersPage search', () => {
  it('opens the user page for a pasted user id instead of searching for it', async () => {
    const requests: Array<string | null> = [];
    useUserListHandler([ERASING_USER]);
    server.use(
      http.get(`${API_BASE}/admin/users`, ({ request }) => {
        requests.push(new URL(request.url).searchParams.get('q'));
        return HttpResponse.json(page([ERASING_USER]));
      }),
    );
    const user = userEvent.setup();
    const { router } = renderPage();

    const search = await screen.findByRole('textbox', { name: 'Search by email, or paste a user id' });
    await user.click(search);
    await user.paste(` ${ERASED_USER.id.toUpperCase()} `);

    await waitFor(() => expect(router.state.location.pathname).toBe(`/admin/users/${ERASED_USER.id}`));
    expect(requests.every((q) => q === null)).toBe(true);
  });

  it('searches by e-mail for any other text', async () => {
    useUserListHandler([ERASING_USER]);
    const user = userEvent.setup();
    const { router } = renderPage();

    await user.type(await screen.findByRole('textbox', { name: 'Search by email, or paste a user id' }), 'leav');

    await waitFor(() => expect(router.state.location.search).toContain('q=leav'));
    expect(router.state.location.pathname).toBe('/admin/users');
  });
});

// E2E-WD-33
describe('AdminUsersPage search and paging', () => {
  it('asks once after a pause in typing and keeps one history entry', async () => {
    const searches: Array<string | null> = [];
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/admin/users`, ({ request }) => {
        searches.push(new URL(request.url).searchParams.get('q'));
        return HttpResponse.json(page([ERASING_USER]));
      }),
    );
    const { router } = renderPage();
    await screen.findByRole('table');

    await userEvent.setup().type(screen.getByRole('textbox', { name: /Search by email/ }), 'leav');

    await waitFor(() => expect(searches).toContain('leav'));
    expect(searches).toEqual([null, 'leav']);
    expect(router.state.historyAction).toBe('REPLACE');
    expect(router.state.location.search).toBe('?q=leav&page=0');
  });

  it('sends no request for the old search on the first page when typing on a later page', async () => {
    const requests: string[] = [];
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/admin/users`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        requests.push(`${params.get('q') ?? ''}@${params.get('page')}`);
        return HttpResponse.json(page([ERASING_USER]));
      }),
    );
    const { router } = renderWithProviders(<AdminUsersPage />, {
      authRoles: ['ADMIN'],
      initialEntries: ['/admin/users?q=old&page=3'],
    });
    await screen.findByRole('table');

    await userEvent.setup().type(screen.getByRole('textbox', { name: /Search by email/ }), 'x');

    await waitFor(() => expect(requests).toContain('oldx@0'));
    expect(requests).toEqual(['old@3', 'oldx@0']);
    expect(router.state.location.search).toBe('?q=oldx&page=0');
  });

  it('keeps the keyboard on the button that leads to the first or the last page', async () => {
    const requests: Array<string | null> = [];
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/admin/users`, ({ request }) => {
        const requested = new URL(request.url).searchParams.get('page');
        requests.push(requested);
        const user = requested === '0' ? { ...ERASING_USER, email: 'first@example.test' } : ERASING_USER;
        return HttpResponse.json({ content: [user], page: Number(requested), size: 20, totalElements: 21, totalPages: 2 });
      }),
    );
    renderWithProviders(<AdminUsersPage />, { authRoles: ['ADMIN'], initialEntries: ['/admin/users?page=1'] });
    expect(await screen.findByText('leaving@example.test')).toBeInTheDocument();
    const user = userEvent.setup();
    const previous = screen.getByRole('button', { name: 'Previous' });

    await user.click(previous);
    expect(await screen.findByText('first@example.test')).toBeInTheDocument();
    expect(previous).toHaveAttribute('aria-disabled', 'true');
    expect(previous).toHaveFocus();

    await user.keyboard('{Enter}');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(requests).toEqual(['1', '0']);

    const next = screen.getByRole('button', { name: 'Next' });
    await user.click(next);
    expect(await screen.findByText('leaving@example.test')).toBeInTheDocument();
    expect(next).toHaveAttribute('aria-disabled', 'true');
    expect(next).toHaveFocus();
  });

  it('offers the last page for a page past the end', async () => {
    const pages: Array<string | null> = [];
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/admin/users`, ({ request }) => {
        const requested = new URL(request.url).searchParams.get('page');
        pages.push(requested);
        return HttpResponse.json(
          requested === '99'
            ? { content: [], page: 99, size: 20, totalElements: 41, totalPages: 3 }
            : { content: [ERASING_USER], page: 2, size: 20, totalElements: 41, totalPages: 3 },
        );
      }),
    );
    renderWithProviders(<AdminUsersPage />, { authRoles: ['ADMIN'], initialEntries: ['/admin/users?page=99'] });

    await userEvent.setup().click(await screen.findByRole('button', { name: 'Go to the last page' }));

    expect(await screen.findByText('leaving@example.test')).toBeInTheDocument();
    expect(pages).toEqual(['99', '2']);
  });
});
