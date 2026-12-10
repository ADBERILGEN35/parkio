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

/** Serves a profile that stores `displayName` and records every PATCH body. */
function serveProfile(displayName: string) {
  const patches: Record<string, unknown>[] = [];
  server.use(
    http.get(`${API_BASE}/users/me`, () => HttpResponse.json(profileWith(displayName))),
    http.patch(`${API_BASE}/users/me`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      patches.push(body);
      return HttpResponse.json(profileWith(displayName, (body.city as string | undefined) ?? null));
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
    fireEvent.change(screen.getByLabelText('City'), { target: { value: 'Izmir' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(patches).toEqual([{ city: 'Izmir' }]));
    expect(screen.queryByText('Enter your name (at least 2 characters)')).not.toBeInTheDocument();
  });
});
