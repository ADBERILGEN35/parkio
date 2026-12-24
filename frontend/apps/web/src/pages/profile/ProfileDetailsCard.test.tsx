import { http, HttpResponse } from 'msw';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders, withLocale } from '@/test/utils';
import { ProfileDetailsCard } from './ProfileDetailsCard';

const USER_ID = '6f9619ff-8b86-4d01-b42d-00cf4fc964ff';

function profileWith(displayName: string, city: string | null = null) {
  return {
    authUserId: USER_ID,
    email: 'driver@parkio.test',
    displayName,
    phoneNumber: null,
    city,
    status: 'ACTIVE',
    createdAt: '2026-11-01T10:00:00Z',
  };
}

/** Serves a profile that stores `displayName`, saves every PATCH into it and records the PATCH bodies. */
function serveProfile(displayName: string) {
  const patches: Record<string, unknown>[] = [];
  let stored = profileWith(displayName);
  server.use(
    http.get(`${API_BASE}/users/me`, () => HttpResponse.json(stored)),
    http.patch(`${API_BASE}/users/me`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      stored = { ...stored, ...body };
      return HttpResponse.json(stored);
    }),
  );
  return patches;
}

/** C22, profile edit: a name the form sends follows the server rule; the stored name passes as it is. */
describe('ProfileDetailsCard display name rule', () => {
  it.each([
    // The sentence the registration form shows for a control character (#979).
    ['tr', 'Görünen ad', 'Profili kaydet', 'Görünen ad: bu değeri kontrol edin.'],
    ['en', 'Display name', 'Save profile', 'Display name: check this value.'],
  ] as const)('refuses a new name with a control character in %s and sends nothing', async (locale, label, save, message) => {
    await withLocale(locale);
    const patches = serveProfile('Ada');
    renderWithProviders(<ProfileDetailsCard />);

    const name = await screen.findByLabelText(label);
    await waitFor(() => expect(name).toHaveValue('Ada'));
    fireEvent.change(name, { target: { value: 'Ada\tLovelace' } });
    fireEvent.click(screen.getByRole('button', { name: save }));

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(patches).toEqual([]);
  });

  it('sends a city change while the name stored before the rule stays as it is', async () => {
    // Stored under the old length rule (Java trim keeps U+3000); stripped as a new name it is 1 character.
    const legacyName = '\u3000A';
    const patches = serveProfile(legacyName);
    renderWithProviders(<ProfileDetailsCard />);

    const name = await screen.findByLabelText('Display name');
    await waitFor(() => expect(name).toHaveValue(legacyName));
    fireEvent.change(screen.getByLabelText('City (optional)'), { target: { value: 'Izmir' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(patches).toEqual([{ city: 'Izmir' }]));
    expect(screen.queryByText('Enter your name (at least 2 characters)')).not.toBeInTheDocument();
  });

  // Review of #996: JavaScript trim() removes these spaces, Java strip() keeps them, so the name is stored as it is.
  it.each([
    ['no-break spaces', '\u00A0\u00A0'],
    ['ideographic spaces (old rule)', '\u3000\u3000'],
  ])('sends a city change while a stored name of %s stays as it is', async (_kind, storedName) => {
    const patches = serveProfile(storedName);
    renderWithProviders(<ProfileDetailsCard />);

    const name = await screen.findByLabelText('Display name');
    await waitFor(() => expect(name).toHaveValue(storedName));
    fireEvent.change(screen.getByLabelText('City (optional)'), { target: { value: 'Izmir' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(patches).toEqual([{ city: 'Izmir' }]));
    expect(screen.queryByText('Your display name can be changed but not removed.')).not.toBeInTheDocument();
  });

  it('checks the next edit against the name it saved', async () => {
    const patches = serveProfile('\u3000A');
    renderWithProviders(<ProfileDetailsCard />);

    const name = await screen.findByLabelText('Display name');
    await waitFor(() => expect(name).toHaveValue('\u3000A'));
    fireEvent.change(name, { target: { value: 'Ada Lovelace' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));
    await waitFor(() => expect(patches).toEqual([{ displayName: 'Ada Lovelace' }]));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();

    // The old stored name is now a new one, and one character once stripped.
    fireEvent.change(name, { target: { value: '\u3000A' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText('Enter your name (at least 2 characters)')).toBeInTheDocument();
    expect(patches).toHaveLength(1);
  });
});
