import { http, HttpResponse } from 'msw';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { PreferencesCard } from './PreferencesCard';
import { ProfileDetailsCard } from './ProfileDetailsCard';
import { VehicleCard } from './VehicleCard';

/** Serves `stored` at `path` and stores a save there, which is answered when the test says so. */
function serveSlowSaves(path: string, method: 'patch' | 'put', stored: Record<string, unknown>) {
  const sent: unknown[] = [];
  let answer: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => (answer = resolve));
  server.use(
    http.get(`${API_BASE}${path}`, () => HttpResponse.json(stored)),
    http[method](`${API_BASE}${path}`, async ({ request }) => {
      const body = (await request.json()) as Record<string, unknown>;
      sent.push(body);
      await answered;
      return HttpResponse.json({ ...stored, ...body });
    }),
  );
  return { sent, answer: () => answer() };
}

/** The fields stay open while a save runs, so that the focus is not lost: its answer must not undo what is changed then. */
describe('an edit made while a save runs', () => {
  it.each([
    ['a new value', 'Ankara'],
    ['the value from before the save', 'Istanbul'],
  ])('stays in the field, unsaved: %s', async (_what, edit) => {
    const saves = serveSlowSaves('/users/me', 'patch', {
      authUserId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
      email: 'driver@parkio.test',
      displayName: 'Ada',
      phoneNumber: null,
      city: 'Istanbul',
      status: 'ACTIVE',
      createdAt: '2026-11-01T10:00:00Z',
    });
    renderWithProviders(<ProfileDetailsCard />);
    const user = userEvent.setup();

    const city = await screen.findByLabelText(/^City/);
    await user.clear(city);
    await user.type(city, 'Izmir{Enter}');
    await waitFor(() => expect(saves.sent).toEqual([{ city: 'Izmir' }]));
    await user.clear(city);
    await user.type(city, edit);
    saves.answer();

    const save = await screen.findByRole('button', { name: 'Save profile' });
    expect(city).toHaveValue(edit);
    expect(save).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it('keeps the switch where the user has put it back', async () => {
    const saves = serveSlowSaves('/users/me/preferences', 'patch', {
      preferredRadiusMeters: 1500,
      notificationsEnabled: true,
      preferredLocale: 'en',
    });
    renderWithProviders(<PreferencesCard />);
    const user = userEvent.setup();

    const notifications = await screen.findByRole('checkbox', { name: /notifications/i });
    await user.click(notifications);
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(saves.sent).toEqual([{ notificationsEnabled: false }]));
    await user.click(notifications);
    saves.answer();

    await screen.findByRole('button', { name: 'Save preferences' });
    expect(notifications).toBeChecked();
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it('keeps the vehicle type that the user has chosen again', async () => {
    const saves = serveSlowSaves('/users/me/vehicle', 'put', { vehicleType: 'SEDAN', plate: null });
    renderWithProviders(<VehicleCard />);
    const user = userEvent.setup();

    const sedan = await screen.findByRole('radio', { name: /Sedan/ });
    await user.click(screen.getByRole('radio', { name: /Motorcycle/ }));
    await user.click(screen.getByRole('button', { name: 'Save vehicle' }));
    await waitFor(() => expect(saves.sent).toEqual([{ vehicleType: 'MOTORCYCLE', plate: null }]));
    await user.click(sedan);
    saves.answer();

    await screen.findByRole('button', { name: 'Save vehicle' });
    expect(sedan).toBeChecked();
  });
});
