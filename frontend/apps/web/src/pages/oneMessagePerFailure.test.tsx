import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import type { ReactElement } from 'react';
import { Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import * as toast from '@/lib/toast';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { CheckEmailPage } from './CheckEmailPage';
import { ForgotPasswordPage } from './ForgotPasswordPage';
import { NotificationsPage } from './NotificationsPage';
import { AccountCard } from './profile/AccountCard';
import { PreferencesCard } from './profile/PreferencesCard';
import { ProfileDetailsCard } from './profile/ProfileDetailsCard';
import { VehicleCard } from './profile/VehicleCard';
import { ResetPasswordPage } from './ResetPasswordPage';

interface Form {
  form: string;
  element: ReactElement;
  /** What it reads first, and the answer. */
  reads?: [path: string, answer: object];
  sends: [method: 'patch' | 'post' | 'put', path: string];
  /** Field label and what is typed there. */
  types?: Record<string, string>;
  /** A choice to press before sending. */
  chooses?: [role: 'checkbox' | 'radio', name: RegExp];
  button: RegExp;
  /** The one sentence for a request without an answer. */
  says: string;
}

const profile = {
  authUserId: '6f9619ff-8b86-4d01-b42d-00cf4fc964ff',
  email: 'tester@parkio.dev',
  displayName: 'Ada',
  phoneNumber: null,
  city: null,
  status: 'ACTIVE',
  createdAt: '2026-11-01T10:00:00Z',
};

const notification = {
  id: 'n-unread',
  type: 'POINT_EARNED',
  channel: 'IN_APP',
  title: 'You earned points',
  body: 'Your spot was verified.',
  metadata: {},
  status: 'SENT',
  createdAt: '2026-11-01T10:00:00Z',
  readAt: null,
};

const forms: Form[] = [
  {
    form: 'a forgotten password',
    element: <ForgotPasswordPage />,
    sends: ['post', '/auth/forgot-password'],
    types: { Email: 'driver@parkio.test' },
    button: /Send instructions/,
    says: 'errors:auth.connectionFailed',
  },
  {
    form: 'the e-mail once more',
    element: <CheckEmailPage />,
    sends: ['post', '/auth/resend-verification'],
    types: { Email: 'driver@parkio.test' },
    button: /Resend the email/,
    says: 'errors:auth.connectionFailed',
  },
  {
    form: 'a new password from a link',
    element: <ResetPasswordPage />,
    sends: ['post', '/auth/reset-password'],
    types: { 'New password': 'Testtest-testtest-1A', 'Confirm password': 'Testtest-testtest-1A' },
    button: /Reset password/,
    says: 'errors:auth.connectionFailed',
  },
  {
    form: 'the password of the account',
    element: <AccountCard />,
    reads: ['/users/me', profile],
    sends: ['post', '/auth/change-password'],
    types: {
      'Current password': 'Testtest-testtest-0A',
      'New password': 'Testtest-testtest-1A',
      'Confirm new password': 'Testtest-testtest-1A',
    },
    button: /Change password/,
    says: 'settings:account.passwordOutcomeUnknown',
  },
  {
    form: 'the profile',
    element: <ProfileDetailsCard />,
    reads: ['/users/me', profile],
    sends: ['patch', '/users/me'],
    types: { 'Display name': ' Lovelace' },
    button: /Save profile/,
    says: 'settings:profile.saveError',
  },
  {
    form: 'the vehicle',
    element: <VehicleCard />,
    reads: ['/users/me/vehicle', { vehicleType: 'SEDAN', plate: null }],
    sends: ['put', '/users/me/vehicle'],
    chooses: ['radio', /Motorcycle/],
    button: /Save vehicle/,
    says: 'settings:vehicle.saveError',
  },
  {
    form: 'the preferences',
    element: <PreferencesCard />,
    reads: ['/users/me/preferences', { preferredRadiusMeters: 1500, notificationsEnabled: true, preferredLocale: 'en' }],
    sends: ['patch', '/users/me/preferences'],
    chooses: ['checkbox', /notifications/i],
    button: /Save preferences/,
    says: 'settings:preferences.saveError',
  },
  {
    form: 'the row of a notification',
    element: <NotificationsPage />,
    reads: ['/notifications/me', [notification]],
    sends: ['patch', '/notifications/:id/read'],
    button: /^Mark as read$/,
    says: 'parking:notifications.markReadError',
  },
];

/** Fills the form in and sends it. The request stays open until `lose`, and then gets no answer. */
async function send({ element, reads, sends: [method, path], types = {}, chooses, button }: Form) {
  let lose!: () => void;
  const lost = new Promise<void>((resolve) => (lose = resolve));
  const sent = vi.fn();
  server.use(
    http.post(`${API_BASE}/auth/reset-password/check`, () => new HttpResponse(null, { status: 204 })),
    http.get(`${API_BASE}/notifications/me/unread-count`, () => HttpResponse.json({ count: 1 })),
    http[method](`${API_BASE}${path}`, async () => {
      sent();
      await lost;
      return HttpResponse.error();
    }),
  );
  if (reads) server.use(http.get(`${API_BASE}${reads[0]}`, () => HttpResponse.json(reads[1])));
  const { router } = renderWithProviders(
    <Routes>
      <Route path="/form" element={element} />
      <Route path="/map" element={<p>Map</p>} />
    </Routes>,
    { authRoles: ['USER'], initialEntries: ['/form?token=reset-token-1'] },
  );
  const user = userEvent.setup();
  for (const [label, text] of Object.entries(types)) await user.type(await screen.findByLabelText(label), text);
  if (chooses) await user.click(await screen.findByRole(chooses[0], { name: chooses[1] }));
  await user.click(await screen.findByRole('button', { name: button }));
  await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
  return { router, lose };
}

// AY-8: with a toast next to the form's own message, a screen reader tells one failure twice, and on a phone the
// toast covers the top of the form.
describe('a request that fails', () => {
  beforeEach(() => {
    vi.spyOn(toast, 'showError').mockImplementation(() => undefined);
  });

  it.each(forms)('is told once, in the form: $form', async (form) => {
    const { lose } = await send(form);

    lose();

    expect(await screen.findByRole('alert')).toHaveTextContent(i18n.t(form.says));
    expect(toast.showError).not.toHaveBeenCalled();
  });

  it.each(forms)('is told by a toast to a user who has left the form: $form', async (form) => {
    const { router, lose } = await send(form);
    await act(() => router.navigate('/map'));

    lose();

    await waitFor(() => expect(toast.showError).toHaveBeenCalledExactlyOnceWith(i18n.t(form.says)));
  });
});
