import {
  SUPPORT_CONTACT_EMAIL,
  type GeocodeResult,
  type Profile,
  type SmartReturnSettings,
  type UserPreference,
  type UserStats,
  type VehicleProfile,
} from '@parkio/types';
import { delay, http, HttpResponse } from 'msw';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { meKeys } from '@/data/keys';
import i18n from '@/i18n';
import { clearUserSessionQueries } from '@/data/sessionQueryCache';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { showError, showSuccess } from '@/lib/toast';
import {
  createTestAppRuntime,
  renderWithProviders as renderWithBaseProviders,
  signInAs,
  withLocale,
} from '@/test/utils';
import { ProfilePage } from './ProfilePage';
import { failNextRead, pressRetry } from '@/test/failedRead';

let runtime: WebAppRuntime;

function renderWithProviders(
  ui: Parameters<typeof renderWithBaseProviders>[0],
  options: Parameters<typeof renderWithBaseProviders>[1] = {},
) {
  return renderWithBaseProviders(ui, { ...options, runtime });
}

const profile: Profile = {
  id: '0b8f6c3a-0000-0000-0000-000000000020',
  authUserId: '0b8f6c3a-0000-0000-0000-000000000021',
  email: 'tester@parkio.dev',
  displayName: 'Test Driver',
  phoneNumber: null,
  city: 'Istanbul',
  status: 'ACTIVE',
  createdAt: '2026-01-01T09:00:00Z',
};

const stats: UserStats = {
  trustScore: 72,
  trustBand: 'HIGH_TRUST',
  totalPoints: 340,
  currentLevel: 3,
};

const preferences: UserPreference = {
  preferredRadiusMeters: 1500,
  notificationsEnabled: true,
  preferredLocale: 'en',
};

const smartReturn: SmartReturnSettings = {
  enabled: false,
  homeLatitude: null,
  homeLongitude: null,
  homeLabel: null,
  defaultReturnTime: '18:30',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
};

const emptyVehicle: VehicleProfile = { vehicleType: null, plate: null };
const GEOCODING_URL = `${API_BASE}/geocoding/search`;

function geocodeResult(overrides: Partial<GeocodeResult> = {}): GeocodeResult {
  return {
    id: 'konak-1',
    displayName: 'Konak, İzmir, Ege Bölgesi, Türkiye',
    primary: 'Konak',
    secondary: 'İzmir',
    lat: 38.4187168,
    lng: 27.1282675,
    ...overrides,
  };
}

function useProfileHandlers(vehicle: VehicleProfile = emptyVehicle, smartReturnSettings: SmartReturnSettings = smartReturn) {
  server.use(
    http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
    http.get(`${API_BASE}/users/me`, () => HttpResponse.json(profile)),
    http.patch(`${API_BASE}/users/me`, () => HttpResponse.json({ ...profile, city: 'Ankara' })),
    http.get(`${API_BASE}/users/me/stats`, () => HttpResponse.json(stats)),
    http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(preferences)),
    http.patch(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(preferences)),
    http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(smartReturnSettings)),
    http.put(`${API_BASE}/users/me/smart-return/settings`, async ({ request }) => {
      const body = (await request.json()) as Partial<SmartReturnSettings>;
      return HttpResponse.json({ ...smartReturnSettings, ...body });
    }),
    http.post(`${API_BASE}/users/me/smart-return/today/left-by-car`, async ({ request }) => {
      const body = (await request.json()) as { expectedReturnAt: string };
      return HttpResponse.json({
        ...smartReturnSettings,
        enabled: true,
        todayStatus: 'LEFT_BY_CAR',
        todayExpectedReturnAt: body.expectedReturnAt,
      });
    }),
    http.post(`${API_BASE}/users/me/smart-return/today/not-by-car`, () =>
      HttpResponse.json({ ...smartReturnSettings, todayStatus: 'NOT_BY_CAR' }),
    ),
    http.post(`${API_BASE}/users/me/smart-return/today/cancel`, () =>
      HttpResponse.json({ ...smartReturnSettings, todayStatus: 'CANCELLED' }),
    ),
    http.get(`${API_BASE}/users/me/vehicle`, () => HttpResponse.json(vehicle)),
    http.put(`${API_BASE}/users/me/vehicle`, () => HttpResponse.json(vehicle)),
    http.get(`${API_BASE}/parking/sessions/history`, () =>
      HttpResponse.json({ items: [], nextCursor: null }),
    ),
  );
}

const enabledSmartReturn: SmartReturnSettings = {
  ...smartReturn,
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Konak',
};

/** The address the page shows, so a test can read what a tab wrote to it. */
function AddressProbe() {
  const location = useLocation();
  return <output data-testid="address">{`${location.pathname}${location.search}`}</output>;
}

function renderProfile(
  props: { smartReturnEnabled?: boolean; savedPlacesEnabled?: boolean; initialEntries?: string[] } = {},
) {
  return renderWithProviders(
    <Routes>
      <Route
        path="/profile"
        element={
          <>
            <ProfilePage {...props} />
            <AddressProbe />
          </>
        }
      />
      <Route path="/login" element={<div>Login page</div>} />
    </Routes>,
    { initialEntries: props.initialEntries ?? ['/profile'] },
  );
}

vi.mock('@/lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/toast')>();
  return { ...actual, showError: vi.fn(actual.showError), showSuccess: vi.fn(actual.showSuccess) };
});

describe('ProfilePage', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  // #666: the switch writes user-service's notificationsEnabled, which notification-service
  // reads before every push (the one on/off source for push).
  it('saves the notifications switch as notificationsEnabled in the user preferences', async () => {
    useProfileHandlers();
    const saved: unknown[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body);
        return HttpResponse.json({ ...preferences, ...body });
      }),
    );
    renderProfile({ initialEntries: ['/profile?section=notifications'] });
    const user = userEvent.setup();

    const toggle = await screen.findByRole('checkbox', { name: 'Push notifications' });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(
      'When off, no push notification is sent to your phone, and Smart Return reminders stop too. It has no effect in the browser; your notifications always appear on the Notifications page.',
    );
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));

    // Only the switch: the search distance belongs to Smart Return and is saved there.
    await waitFor(() => expect(saved).toEqual([{ notificationsEnabled: false }]));
  });

  it('names the push switch in Turkish and says it has no effect in the browser', async () => {
    await withLocale('tr');
    useProfileHandlers();
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () =>
        HttpResponse.json({ ...preferences, preferredLocale: 'tr' }),
      ),
    );
    renderProfile({ initialEntries: ['/profile?section=notifications'] });

    const toggle = await screen.findByRole('checkbox', { name: 'Anlık bildirimler' });
    expect(toggle).toHaveAccessibleDescription(
      'Kapalıyken telefonunuza hiçbir anlık bildirim gönderilmez; Akıllı Dönüş hatırlatmaları da durur. Tarayıcıda bir etkisi yoktur; bildirimleriniz Bildirimler sayfasında her zaman görünür.',
    );
    expect(screen.queryByText('Tercih edilen arama yarıçapı')).not.toBeInTheDocument();
    expect(screen.queryByRole('slider')).not.toBeInTheDocument();
  });

  function useStoredPreferences() {
    const saved: unknown[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body);
        stored = { ...stored, ...body };
        return HttpResponse.json(stored);
      }),
    );
    return saved;
  }

  it('saves only the distance the arrow keys settle on, once', async () => {
    useProfileHandlers();
    const saved = useStoredPreferences();
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    vi.mocked(showSuccess).mockClear();

    const group = await screen.findByRole('radiogroup', { name: 'Smart Return search distance' });
    within(group).getByRole('radio', { name: '1.5 km' }).focus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');

    // The selection moves at once, from 1.5 km over 1 km to 600 m.
    expect(within(group).getByRole('radio', { name: '600 m' })).toHaveAttribute('aria-checked', 'true');
    expect(within(group).getByRole('radio', { name: '600 m' })).toHaveFocus();
    await waitFor(() => expect(saved).toEqual([{ preferredRadiusMeters: 600 }]), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(saved).toEqual([{ preferredRadiusMeters: 600 }]);
    expect(showSuccess).toHaveBeenCalledTimes(1);
  });

  it('still saves a distance chosen just before leaving Smart Return, as it leaves', async () => {
    useProfileHandlers();
    const saved = useStoredPreferences();
    // The choice's rest never ends here, so only leaving can save it.
    const setTimer = globalThis.setTimeout;
    const restTimer = vi
      .spyOn(globalThis, 'setTimeout')
      .mockImplementation(((run: () => void, ms?: number) =>
        setTimer(ms === 600 ? () => undefined : run, ms)) as typeof setTimeout);
    onTestFinished(() => {
      restTimer.mockRestore();
    });
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    const group = await screen.findByRole('radiogroup', { name: 'Smart Return search distance' });
    within(group).getByRole('radio', { name: '1.5 km' }).focus();
    await user.keyboard('{ArrowLeft}');
    await user.click(screen.getByRole('tab', { name: 'Vehicle' }));

    expect(screen.queryByRole('radiogroup', { name: 'Smart Return search distance' })).not.toBeInTheDocument();
    await waitFor(() => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }]), { timeout: 3000 });
    expect(restTimer.mock.calls.filter(([, ms]) => ms === 600)).toHaveLength(1);
  });

  it.each([
    ['after a rest', false],
    ['and leaving at once', true],
  ])('saves nothing when the chips settle back on the stored distance, %s', async (_name, leave) => {
    useProfileHandlers();
    const saved = useStoredPreferences();
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    vi.mocked(showSuccess).mockClear();

    const group = await screen.findByRole('radiogroup', { name: 'Smart Return search distance' });
    within(group).getByRole('radio', { name: '1.5 km' }).focus();
    await user.keyboard('{ArrowLeft}{ArrowRight}');
    expect(within(group).getByRole('radio', { name: '1.5 km' })).toHaveAttribute('aria-checked', 'true');
    if (leave) await user.click(screen.getByRole('tab', { name: 'Vehicle' }));

    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(saved).toEqual([]);
    expect(showSuccess).not.toHaveBeenCalled();
  });

  it('keeps the last distance when the user leaves and comes back while a save is under way', async () => {
    useProfileHandlers();
    const saved = useStoredPreferences();
    let answerFirst!: () => void;
    const firstAnswer = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    server.use(
      http.patch(
        `${API_BASE}/users/me/preferences`,
        async () => {
          saved.push({ preferredRadiusMeters: 1000 });
          await firstAnswer;
          return HttpResponse.json({ ...preferences, preferredRadiusMeters: 1000 });
        },
        { once: true },
      ),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('radio', { name: '1 km' }));
    await user.click(screen.getByRole('tab', { name: 'Vehicle' }));
    await waitFor(() => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }]), { timeout: 3000 });
    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));

    // The save that the card started before it was left still shows.
    expect(await screen.findByRole('radio', { name: '1 km' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: '600 m' }));
    await user.click(screen.getByRole('radio', { name: '1.5 km' }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    answerFirst();

    await waitFor(
      () => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }, { preferredRadiusMeters: 1500 }]),
      { timeout: 3000 },
    );
    expect(screen.getByRole('radio', { name: '1.5 km' })).toHaveAttribute('aria-checked', 'true');
  });

  it('keeps showing the distance under way while another preference is saved after it', async () => {
    useProfileHandlers();
    const sent: unknown[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        sent.push(Object.keys((await request.json()) as object));
        await delay('infinite');
      }),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('radio', { name: '1 km' }));
    await user.click(screen.getByRole('tab', { name: 'Notifications' }));
    await waitFor(() => expect(sent).toEqual([['preferredRadiusMeters']]));
    await user.click(await screen.findByRole('checkbox', { name: 'Push notifications' }));
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));
    await waitFor(() => expect(sent).toHaveLength(2));
    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));

    expect(await screen.findByRole('radio', { name: '1 km' })).toHaveAttribute('aria-checked', 'true');
  });

  it('does not jump back to the old distance as a save ends', async () => {
    useProfileHandlers();
    server.use(
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        // Long enough for the page to draw the save as under way first, as with a real server.
        await delay(60);
        return HttpResponse.json({ ...preferences, ...((await request.json()) as Partial<UserPreference>) });
      }),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    vi.mocked(showSuccess).mockClear();
    const group = await screen.findByRole('radiogroup', { name: 'Smart Return search distance' });
    const shown: (string | null | undefined)[] = [];
    const watch = new MutationObserver(() =>
      shown.push(group.querySelector('[role="radio"][aria-checked="true"]')?.textContent),
    );
    watch.observe(group, { attributes: true, subtree: true, attributeFilter: ['aria-checked'] });
    onTestFinished(() => watch.disconnect());

    await user.click(within(group).getByRole('radio', { name: '1 km' }));
    await waitFor(() => expect(showSuccess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(shown).toEqual(['1 km']);
  });

  it('saves the first distance again when it is chosen after another one that waits its turn', async () => {
    useProfileHandlers();
    const saved: unknown[] = [];
    let answerFirst!: () => void;
    const firstAnswer = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(preferences)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body.preferredRadiusMeters);
        if (saved.length === 1) await firstAnswer;
        return HttpResponse.json({ ...preferences, ...body });
      }),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('radio', { name: '1 km' }));
    await waitFor(() => expect(saved).toEqual([1000]), { timeout: 3000 });
    await user.click(screen.getByRole('radio', { name: '600 m' }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(screen.getByRole('radio', { name: '600 m' })).toHaveAttribute('aria-checked', 'true');
    await user.click(screen.getByRole('radio', { name: '1 km' }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    answerFirst();

    await waitFor(() => expect(saved).toEqual([1000, 600, 1000]), { timeout: 3000 });
  });

  it('keeps the saves of one account away from another that signs in meanwhile', async () => {
    useProfileHandlers();
    const saved: unknown[] = [];
    let answerFirst!: () => void;
    const firstAnswer = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(preferences)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body.preferredRadiusMeters);
        await firstAnswer;
        return HttpResponse.json({ ...preferences, ...body });
      }),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    vi.mocked(showSuccess).mockClear();
    vi.mocked(showError).mockClear();
    await user.click(await screen.findByRole('radio', { name: '1 km' }));
    await waitFor(() => expect(saved).toEqual([1000]), { timeout: 3000 });
    // Waits its turn behind the first save.
    await user.click(screen.getByRole('radio', { name: '600 m' }));
    await user.click(screen.getByRole('tab', { name: 'Vehicle' }));

    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () =>
        HttpResponse.json({ ...preferences, preferredRadiusMeters: 2500 }),
      ),
    );
    act(() => {
      runtime.authStore.getState().clearSession();
      runtime.authStore.getState().setSession('other-access-token', {
        id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
        email: 'other@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });
      void clearUserSessionQueries(runtime.queryClient);
    });
    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    expect(await screen.findByRole('radio', { name: '2.5 km' })).toHaveAttribute('aria-checked', 'true');
    answerFirst();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(screen.getByRole('radio', { name: '2.5 km' })).toHaveAttribute('aria-checked', 'true');
    // The save that waited would have gone out as the account that is signed in now.
    expect(saved).toEqual([1000]);
    expect(showSuccess).not.toHaveBeenCalled();
    expect(showError).not.toHaveBeenCalled();
  });

  describe('a save answered after another account has signed in', () => {
    interface LateSave {
      section: string;
      /** Another section to go to, by its tab. */
      leaveTo: string;
      send: { method: 'patch' | 'put' | 'post'; path: string };
      /** What the server answers with, and where the page keeps and reads it. */
      stored: object;
      key: readonly unknown[];
      read: string;
      nextAccounts: object;
      press: (user: ReturnType<typeof userEvent.setup>) => Promise<void>;
    }

    const preferencesSave = {
      send: { method: 'patch', path: '/users/me/preferences' },
      stored: preferences,
      key: meKeys.preferences(),
      read: '/users/me/preferences',
      nextAccounts: { ...preferences, preferredRadiusMeters: 2500 },
    } as const;
    const smartReturnSave = {
      section: 'smart-return',
      leaveTo: 'Vehicle',
      stored: enabledSmartReturn,
      key: meKeys.smartReturn(),
      read: '/users/me/smart-return',
      nextAccounts: { ...enabledSmartReturn, homeLabel: 'Bornova' },
    } as const;
    const smartReturnSettings = { method: 'put', path: '/users/me/smart-return/settings' } as const;
    const pressButtons =
      (...names: string[]) =>
      async (user: ReturnType<typeof userEvent.setup>) => {
        for (const name of names) await user.click(await screen.findByRole('button', { name }));
      };

    const saves = {
      language: {
        ...preferencesSave,
        section: 'profile',
        leaveTo: 'Bildirimler',
        press: async (user) => user.click(await screen.findByRole('radio', { name: 'Türkçe' })),
      },
      notifications: {
        ...preferencesSave,
        section: 'notifications',
        leaveTo: 'Smart Return',
        press: async (user) => {
          await user.click(await screen.findByRole('checkbox', { name: 'Push notifications' }));
          await user.click(screen.getByRole('button', { name: 'Save preferences' }));
        },
      },
      profile: {
        section: 'profile',
        leaveTo: 'Vehicle',
        send: { method: 'patch', path: '/users/me' },
        stored: { ...profile, phoneNumber: '+905550000001' },
        key: meKeys.profile(),
        read: '/users/me',
        nextAccounts: { ...profile, displayName: 'Next Driver' },
        press: async (user) => {
          await user.type(await screen.findByLabelText('Phone number (optional)'), '+905550000001');
          await user.click(screen.getByRole('button', { name: 'Save profile' }));
        },
      },
      vehicle: {
        section: 'vehicle',
        leaveTo: 'Smart Return',
        send: { method: 'put', path: '/users/me/vehicle' },
        stored: { vehicleType: null, plate: '34ABC123' },
        key: meKeys.vehicle(),
        read: '/users/me/vehicle',
        nextAccounts: { vehicleType: 'SUV', plate: '35XYZ9' },
        press: async (user) => {
          await user.type(await screen.findByLabelText(/Plate/), '34ABC123');
          await user.click(screen.getByRole('button', { name: 'Save vehicle' }));
        },
      },
      'Smart Return day': {
        ...smartReturnSave,
        send: { method: 'post', path: '/users/me/smart-return/today/not-by-car' },
        press: pressButtons('Not by car'),
      },
      'Smart Return settings': {
        ...smartReturnSave,
        send: smartReturnSettings,
        press: pressButtons('Smart Return settings', 'Turn off Smart Return'),
      },
      'home deletion': {
        ...smartReturnSave,
        send: smartReturnSettings,
        stored: smartReturn,
        press: pressButtons('Smart Return settings', 'Delete saved home area', 'Delete'),
      },
    } satisfies Record<string, LateSave>;

    beforeEach(() => useProfileHandlers(emptyVehicle, enabledSmartReturn));

    /** Presses save, has another account sign in before the answer, and lets the answer arrive. */
    async function answerLate({ send, ...save }: LateSave, leave: boolean, answer: () => Response) {
      const sent = vi.fn();
      let release!: () => void;
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      server.use(
        http[send.method](`${API_BASE}${send.path}`, async () => {
          sent();
          await released;
          return answer();
        }),
      );
      renderProfile({ smartReturnEnabled: true, initialEntries: [`/profile?section=${save.section}`] });
      const user = userEvent.setup();
      vi.mocked(showSuccess).mockClear();
      vi.mocked(showError).mockClear();
      await save.press(user);
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
      if (leave) await user.click(screen.getByRole('tab', { name: save.leaveTo }));

      // A reload that is answered would hide a wrong write by replacing it.
      server.use(http.get(`${API_BASE}${save.read}`, () => delay('infinite')));
      act(() => {
        runtime.authStore.getState().clearSession();
        runtime.authStore.getState().setSession('other-access-token', {
          id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
          email: 'other@parkio.dev',
          status: 'ACTIVE',
          roles: ['USER'],
        });
        void clearUserSessionQueries(runtime.queryClient);
        runtime.queryClient.setQueryData(save.key, save.nextAccounts);
      });
      release();
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    const names = Object.keys(saves) as (keyof typeof saves)[];
    const cases = names.flatMap((name) => [
      { name, state: 'left', leave: true },
      { name, state: 'still open', leave: false },
    ]);

    it.each(cases)('is kept out of its cache and not reported: $name, card $state', async ({ name, leave }) => {
      await answerLate(saves[name], leave, () => HttpResponse.json(saves[name].stored));

      expect(runtime.queryClient.getQueryData(saves[name].key)).toEqual(saves[name].nextAccounts);
      expect(showSuccess).not.toHaveBeenCalled();
      expect(showError).not.toHaveBeenCalled();
    });

    it.each(cases)('is not reported when it was refused: $name, card $state', async ({ name, leave }) => {
      await answerLate(saves[name], leave, () =>
        HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Failed.'), { status: 500 }),
      );

      expect(showError).not.toHaveBeenCalled();
    });
  });

  /** The server stores the first distance, but its answer is lost on the way back. */
  function useLostFirstAnswer() {
    useProfileHandlers();
    const saved: unknown[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body);
        stored = { ...stored, ...body };
        return saved.length === 1 ? HttpResponse.error() : HttpResponse.json(stored);
      }),
    );
    return saved;
  }

  it('shows and compares with what the server holds after an answer was lost', async () => {
    const saved = useLostFirstAnswer();
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    vi.mocked(showError).mockClear();

    await user.click(await screen.findByRole('radio', { name: '1 km' }));
    await waitFor(() => expect(showError).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await waitFor(() => expect(screen.getByRole('radio', { name: '1 km' })).toHaveAttribute('aria-checked', 'true'));

    await user.click(screen.getByRole('radio', { name: '600 m' }));
    await user.click(screen.getByRole('radio', { name: '1.5 km' }));
    await waitFor(
      () => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }, { preferredRadiusMeters: 1500 }]),
      { timeout: 3000 },
    );
  });

  it('saves the old distance again while the reload after a lost answer is still under way', async () => {
    const saved = useLostFirstAnswer();
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    const oneKm = await screen.findByRole('radio', { name: '1 km' });
    const reloading = vi.fn();
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => {
        reloading();
        return new Promise<never>(() => undefined);
      }),
    );

    await user.click(oneKm);
    await waitFor(() => expect(reloading).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await user.click(screen.getByRole('radio', { name: '600 m' }));
    await user.click(screen.getByRole('radio', { name: '1.5 km' }));

    await waitFor(
      () => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }, { preferredRadiusMeters: 1500 }]),
      { timeout: 3000 },
    );
  });

  it('keeps a saved distance when the reload after a lost answer comes in later', async () => {
    const saved = useLostFirstAnswer();
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();
    vi.mocked(showSuccess).mockClear();
    const oneKm = await screen.findByRole('radio', { name: '1 km' });
    let answerReload!: () => void;
    const reloadAnswer = new Promise<void>((resolve) => {
      answerReload = resolve;
    });
    const reloading = vi.fn();
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, async () => {
        reloading();
        await reloadAnswer;
        return HttpResponse.json({ ...preferences, preferredRadiusMeters: 1000 });
      }),
    );

    await user.click(oneKm);
    await waitFor(() => expect(reloading).toHaveBeenCalledTimes(1), { timeout: 3000 });
    await user.click(screen.getByRole('radio', { name: '600 m' }));
    await waitFor(() => expect(showSuccess).toHaveBeenCalledTimes(1), { timeout: 3000 });
    answerReload();
    await new Promise((resolve) => setTimeout(resolve, 300));

    expect(saved).toEqual([{ preferredRadiusMeters: 1000 }, { preferredRadiusMeters: 600 }]);
    expect(screen.getByRole('radio', { name: '600 m' })).toHaveAttribute('aria-checked', 'true');
  });

  it('saves the first distance again when another one is already on its way to the server', async () => {
    useProfileHandlers();
    const saved: unknown[] = [];
    let answerFirst!: () => void;
    const firstAnswer = new Promise<void>((resolve) => {
      answerFirst = resolve;
    });
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(preferences)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body);
        if (saved.length === 1) await firstAnswer;
        return HttpResponse.json({ ...preferences, ...body });
      }),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    const group = await screen.findByRole('radiogroup', { name: 'Smart Return search distance' });
    await user.click(within(group).getByRole('radio', { name: '1 km' }));
    await waitFor(() => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }]), { timeout: 3000 });
    // The page still knows 1.5 km as the stored distance, but the server is about to store 1 km.
    await user.click(within(group).getByRole('radio', { name: '1.5 km' }));
    await new Promise((resolve) => setTimeout(resolve, 900));
    answerFirst();

    await waitFor(
      () => expect(saved).toEqual([{ preferredRadiusMeters: 1000 }, { preferredRadiusMeters: 1500 }]),
      { timeout: 3000 },
    );
    await waitFor(() =>
      expect(within(group).getByRole('radio', { name: '1.5 km' })).toHaveAttribute('aria-checked', 'true'),
    );
  });

  it('offers the Smart Return search distance next to Smart Return and saves the chosen one', async () => {
    useProfileHandlers();
    const saved: unknown[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        saved.push(body);
        stored = { ...stored, ...body };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    const group = await screen.findByRole('radiogroup', { name: 'Smart Return search distance' });
    expect(
      screen.getByText('Near your return time, we look for free spots within this distance of your home.'),
    ).toBeInTheDocument();
    expect(within(group).getAllByRole('radio').map((radio) => radio.textContent)).toEqual([
      '300 m',
      '600 m',
      '1 km',
      '1.5 km',
      '2.5 km',
    ]);
    expect(within(group).getByRole('radio', { name: '1.5 km' })).toHaveAttribute('aria-checked', 'true');

    await user.click(within(group).getByRole('radio', { name: '600 m' }));

    await waitFor(() => expect(saved).toEqual([{ preferredRadiusMeters: 600 }]), { timeout: 3000 });
    await waitFor(() =>
      expect(within(group).getByRole('radio', { name: '600 m' })).toHaveAttribute('aria-checked', 'true'),
    );
    expect(within(group).getByRole('radio', { name: '1.5 km' })).toHaveAttribute('aria-checked', 'false');
  });

  it('renders the impact stats from the backend', async () => {
    useProfileHandlers();
    renderProfile();

    expect(await screen.findByText('340')).toBeInTheDocument(); // total points
    expect(screen.getByText('72')).toBeInTheDocument(); // trust score
    expect(screen.getByText('High trust')).toBeInTheDocument(); // trust band
  });

  it('shows the Profile & Account section by default', async () => {
    useProfileHandlers();
    renderProfile();

    expect(await screen.findByLabelText('Display name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('switches visible sections when a section tab is selected', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    // Account section is active by default.
    expect(await screen.findByLabelText('Display name')).toBeInTheDocument();

    // Switch to Notifications — the push switch appears, the profile form goes away.
    await user.click(screen.getByRole('tab', { name: 'Notifications' }));
    expect(await screen.findByRole('checkbox', { name: 'Push notifications' })).toBeInTheDocument();
    expect(screen.queryByText('Preferred search radius')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Display name')).not.toBeInTheDocument();

    // Switch to Trust & Progress — the honest "no streaks" note appears.
    await user.click(screen.getByRole('tab', { name: 'Trust & progress' }));
    expect(
      await screen.findByText(
        'Your trust score starts at 100. A moderator’s decision can lower it; spots of yours that are verified or claimed raise it again. No feature depends on it today.',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    expect(await screen.findByText('Private by design')).toBeInTheDocument();
    // The description says what the feature does: a parking check near home before the user
    // returns, not a reminder to leave a spot for neighbours (#811).
    expect(
      screen.getByText(
        'Checks for free parking near your saved home shortly before you get back, and lets you know if a spot is open.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/neighbo/i)).not.toBeInTheDocument();
  });

  it('moves between the section tabs with the arrow keys, with one Tab stop', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    const account = await screen.findByRole('tab', { name: 'Profile & Account' });
    expect(account).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: 'Vehicle' })).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: 'Profile & Account' })).toBeInTheDocument();

    account.focus();
    await user.keyboard('{ArrowRight}');
    const vehicle = screen.getByRole('tab', { name: 'Vehicle' });
    expect(vehicle).toHaveFocus();
    expect(vehicle).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Vehicle' })).toBeInTheDocument();

    await user.keyboard('{End}');
    expect(screen.getByRole('tab', { name: 'Trust & progress' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('tab', { name: 'Profile & Account' })).toHaveFocus();
  });

  it('writes the chosen section to the address, so a reload or a shared link opens it', async () => {
    useProfileHandlers(emptyVehicle, enabledSmartReturn);
    renderProfile({ smartReturnEnabled: true });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));
    expect(screen.getByTestId('address')).toHaveTextContent('/profile?section=vehicle');

    // Chosen from the tabs, the section keeps focus on its tab; only a link to it moves focus.
    const smartReturnTab = screen.getByRole('tab', { name: 'Smart Return' });
    await user.click(smartReturnTab);
    expect(screen.getByTestId('address')).toHaveTextContent('/profile?section=smart-return');
    expect(await screen.findByRole('region', { name: "Today's Smart Return" })).toBeInTheDocument();
    // A link moves focus after 350 ms; give it the time it would take.
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(smartReturnTab).toHaveFocus();

    smartReturnTab.focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByTestId('address')).toHaveTextContent('/profile?section=parking-history');
  });

  it('moves between the languages with the arrow keys, with one Tab stop', async () => {
    useProfileHandlers();
    const bodies: unknown[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        bodies.push(body);
        stored = { ...stored, ...body };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    const english = await screen.findByRole('radio', { name: 'English' });
    expect(english).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'Türkçe' })).toHaveAttribute('tabindex', '-1');

    english.focus();
    await user.keyboard('{ArrowLeft}');

    const turkish = screen.getByRole('radio', { name: 'Türkçe' });
    expect(turkish).toHaveFocus();
    await waitFor(() => expect(turkish).toHaveAttribute('aria-checked', 'true'));
    expect(turkish).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('radio', { name: 'English' })).toHaveAttribute('tabindex', '-1');
    await waitFor(() => expect(bodies).toEqual([{ preferredLocale: 'tr' }]));
  });

  it('wraps the section tabs on a narrow screen instead of hiding or cutting them', async () => {
    useProfileHandlers();
    renderProfile();

    const tablist = await screen.findByRole('tablist');
    expect(tablist).toHaveClass('flex-wrap');
    expect(tablist).not.toHaveClass('overflow-x-auto');
    for (const tab of screen.getAllByRole('tab')) {
      expect(tab.querySelector('.truncate')).toBeNull();
    }
  });

  it('stays on the chosen section when the language changes after arriving with ?section=', async () => {
    useProfileHandlers();
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });
    const user = userEvent.setup();

    await screen.findByText('Private by design');
    await user.click(screen.getByRole('tab', { name: 'Profile & Account' }));
    await user.click(await screen.findByRole('radio', { name: 'Türkçe' }));

    expect(await screen.findByRole('tab', { name: 'Profil ve hesap' })).toHaveAttribute('aria-selected', 'true');
  });

  it('writes the avatar initial with the Turkish capital İ', async () => {
    await withLocale('tr');
    useProfileHandlers();
    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json({ ...profile, displayName: 'ismail' })),
    );
    renderProfile();

    expect(await screen.findByRole('heading', { name: 'ismail' })).toBeInTheDocument();
    expect(screen.getByText('İ')).toBeInTheDocument();
  });

  it('shows the vehicle empty state when no vehicle is configured', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));

    expect(await screen.findByText(/No vehicle saved yet/)).toBeInTheDocument();
  });

  it('shows the current vehicle when one is configured', async () => {
    useProfileHandlers({ vehicleType: 'SUV', plate: '34ABC123' });
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));

    expect(await screen.findByText('34ABC123')).toBeInTheDocument();
  });

  // #811: the profile's vehicle types and the share form's sizes are two lists. An option keeps its
  // short name and shows its counterpart in the other list on a second line; a truck driver is told,
  // also through the screen reader, which spots fit.
  it('names the share form size each vehicle matches, and tells a truck driver which spots fit (#811)', async () => {
    useProfileHandlers({ vehicleType: 'SMALL_CAR', plate: null });
    renderProfile();
    const user = userEvent.setup();
    const truckNote = 'Only spots marked “All vehicles” fit a truck.';

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));

    const smallCar = await screen.findByRole('radio', { name: /^Small car/ });
    expect(smallCar).toBeChecked();
    expect(within(smallCar.closest('label')!).getByText('Hatchback')).toBeInTheDocument();
    expect(screen.queryByText(truckNote)).not.toBeInTheDocument();

    await user.click(screen.getByRole('radio', { name: 'Truck' }));

    const note = screen.getByText(truckNote);
    expect(note.closest('[aria-live="polite"]')).not.toBeNull();
    expect(screen.getByRole('radio', { name: 'Truck' })).toHaveAccessibleDescription(truckNote);
  });

  it('shows the matching names and the truck note in Turkish too (#811)', async () => {
    await withLocale('tr');
    useProfileHandlers({ vehicleType: 'TRUCK', plate: null });
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Araç' }));

    expect(await screen.findByRole('radio', { name: 'Kamyonet' })).toBeChecked();
    const smallCar = screen.getByRole('radio', { name: /^Küçük araç/ });
    expect(smallCar).not.toBeChecked();
    expect(within(smallCar.closest('label')!).getByText('Hatchback')).toBeInTheDocument();
    expect(
      screen.getByText('Kamyonete yalnızca “Tüm araçlar” olarak işaretlenen park yerleri uyar.'),
    ).toBeInTheDocument();
  });

  it('shows a saved confirmation after a successful profile update', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    expect(await screen.findByText('Istanbul')).toBeInTheDocument();
    const cityField = await screen.findByLabelText('City (optional)');
    await user.clear(cityField);
    await user.type(cityField, 'Ankara');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByText('Ankara')).toBeInTheDocument();
  });

  it('clears the phone number and the city when the fields are emptied', async () => {
    useProfileHandlers();
    const filled: Profile = { ...profile, phoneNumber: '+90 532 000 00 01', city: 'İzmir' };
    const bodies: unknown[] = [];
    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json(filled)),
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json({ ...filled, phoneNumber: null, city: null });
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.clear(await screen.findByLabelText('Phone number (optional)'));
    await user.clear(screen.getByLabelText('City (optional)'));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(bodies).toEqual([{ phoneNumber: '', city: '' }]));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('refuses an emptied display name instead of reporting it saved', async () => {
    useProfileHandlers();
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(profile);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.clear(await screen.findByLabelText('Display name'));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(
      await screen.findByText('Your display name can be changed but not removed.'),
    ).toBeInTheDocument();
    expect(bodies).toEqual([]);
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
  });

  it('sends only the changed fields, so a save does not undo a newer value saved elsewhere', async () => {
    useProfileHandlers();
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        const body = (await request.json()) as Partial<Profile>;
        bodies.push(body);
        return HttpResponse.json({ ...profile, ...body });
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Phone number (optional)'), '+90 555 111 22 33');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    // In the form user-service stores it (C15): separators removed.
    await waitFor(() => expect(bodies).toEqual([{ phoneNumber: '+905551112233' }]));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByLabelText('Phone number (optional)')).toHaveValue('+905551112233');
  });

  it('refuses a changed phone number that breaks the rule, in Turkish, and sends nothing', async () => {
    await withLocale('tr');
    useProfileHandlers();
    const bodies: unknown[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        bodies.push(await request.json());
        return HttpResponse.json(profile);
      }),
      http.get(`${API_BASE}/users/me/preferences`, () =>
        HttpResponse.json({ ...preferences, preferredLocale: 'tr' }),
      ),
    );
    renderProfile();
    const user = userEvent.setup();

    const phone = await screen.findByRole('textbox', { name: 'Telefon numarası (isteğe bağlı)' });
    await user.type(phone, '0532-ABC');
    await user.click(screen.getByRole('button', { name: 'Profili kaydet' }));

    const message = 'Geçerli bir telefon numarası girin: başta isteğe bağlı + ve 8–15 rakam.';
    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(phone).toHaveAccessibleDescription(
      `Başta isteğe bağlı + ve 8–15 rakam. Boşluk, -, ., ( ve ) yok sayılır. ${message}`,
    );
    expect(bodies).toEqual([]);
  });

  it('saves other fields while a phone number stored before the rule stays as it is', async () => {
    useProfileHandlers();
    const stored: Profile = { ...profile, phoneNumber: 'call after six' };
    const bodies: unknown[] = [];
    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        const body = (await request.json()) as Partial<Profile>;
        bodies.push(body);
        return HttpResponse.json({ ...stored, ...body });
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    const city = await screen.findByLabelText('City (optional)');
    await user.clear(city);
    await user.type(city, 'Ankara');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(bodies).toEqual([{ city: 'Ankara' }]));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('follows a newer phone number over an untouched one stored before the rule', async () => {
    useProfileHandlers();
    let stored: Profile = { ...profile, phoneNumber: 'call after six' };
    server.use(http.get(`${API_BASE}/users/me`, () => HttpResponse.json(stored)));
    renderProfile();

    expect(await screen.findByLabelText('Phone number (optional)')).toHaveValue('call after six');
    // The phone app saves a new number; this tab refetches.
    stored = { ...stored, phoneNumber: '+905550000099' };
    await runtime.queryClient.refetchQueries({ queryKey: ['me', 'profile'] });

    await waitFor(() => expect(screen.getByLabelText('Phone number (optional)')).toHaveValue('+905550000099'));
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('refuses a changed plate that breaks the rule and sends a valid one in its stored form', async () => {
    useProfileHandlers();
    const bodies: VehicleProfile[] = [];
    server.use(
      http.put(`${API_BASE}/users/me/vehicle`, async ({ request }) => {
        const body = (await request.json()) as VehicleProfile;
        bodies.push(body);
        return HttpResponse.json(body);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));
    const plate = await screen.findByLabelText(/Plate/);
    expect(plate).toHaveAccessibleDescription('2 to 10 letters or digits. Spaces, - and . are ignored.');
    await user.type(plate, '3');
    await user.click(screen.getByRole('button', { name: 'Save vehicle' }));
    expect(await screen.findByText('Enter a valid plate: 2 to 10 letters or digits.')).toBeInTheDocument();
    expect(bodies).toEqual([]);

    await user.clear(plate);
    await user.type(plate, '35 abc-12');
    await user.click(screen.getByRole('button', { name: 'Save vehicle' }));

    await waitFor(() => expect(bodies).toEqual([{ vehicleType: null, plate: '35ABC12' }]));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('keeps a plate stored before the rule when only the vehicle type changes', async () => {
    const storedVehicle: VehicleProfile = { vehicleType: null, plate: '34 ABC 1234567' };
    useProfileHandlers(storedVehicle);
    const bodies: VehicleProfile[] = [];
    server.use(
      http.put(`${API_BASE}/users/me/vehicle`, async ({ request }) => {
        const body = (await request.json()) as VehicleProfile;
        bodies.push(body);
        return HttpResponse.json(body);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));
    await user.click(await screen.findByRole('radio', { name: /Sedan/ }));
    await user.click(screen.getByRole('button', { name: 'Save vehicle' }));

    await waitFor(() => expect(bodies).toEqual([{ vehicleType: 'SEDAN', plate: '34 ABC 1234567' }]));
  });

  it('keeps the vehicle form and the typed plate when a background refresh fails', async () => {
    useProfileHandlers({ vehicleType: 'SUV', plate: '34ABC123' });
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));
    const plate = await screen.findByLabelText(/Plate/);
    await user.clear(plate);
    await user.type(plate, '35XYZ9');

    server.use(
      http.get(`${API_BASE}/users/me/vehicle`, () =>
        HttpResponse.json({ code: 'INTERNAL_ERROR', message: 'boom' }, { status: 500 }),
      ),
    );
    await runtime.queryClient.refetchQueries({ queryKey: ['me', 'vehicle'] });
    await waitFor(() =>
      expect(runtime.queryClient.getQueryState(['me', 'vehicle'])?.status).toBe('error'),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(screen.getByLabelText(/Plate/)).toHaveValue('35XYZ9');
  });

  it('shows newer profile values from the server in the fields the user did not touch', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Phone number (optional)'), '+90 555');
    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json({ ...profile, city: 'Ankara' })),
    );
    await runtime.queryClient.refetchQueries({ queryKey: ['me'] });

    await waitFor(() => expect(screen.getByLabelText('City (optional)')).toHaveValue('Ankara'));
    expect(screen.getByLabelText('Phone number (optional)')).toHaveValue('+90 555');
  });

  it('keeps a shown field error through a background refresh', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Phone number (optional)'), '1'.repeat(33));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Phone number must be 32 characters or fewer')).toBeInTheDocument();

    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json({ ...profile, city: 'Ankara' })),
    );
    await runtime.queryClient.refetchQueries({ queryKey: ['me'] });

    await waitFor(() => expect(screen.getByDisplayValue('Ankara')).toBeInTheDocument());
    expect(screen.getByText('Phone number must be 32 characters or fewer')).toBeInTheDocument();
  });

  it('does not send a saved field back after another device changed it', async () => {
    useProfileHandlers();
    let stored: Profile = { ...profile };
    const bodies: unknown[] = [];
    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        const body = (await request.json()) as Partial<Profile>;
        bodies.push(body);
        stored = { ...stored, ...body };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Phone number (optional)'), '+90 555 000 00 01');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();

    // The phone app changes the number; this tab refetches.
    stored = { ...stored, phoneNumber: '+90 555 000 00 99' };
    await runtime.queryClient.refetchQueries({ queryKey: ['me', 'profile'] });
    await waitFor(() =>
      expect(screen.getByLabelText('Phone number (optional)')).toHaveValue('+90 555 000 00 99'),
    );

    const city = screen.getByLabelText('City (optional)');
    await user.clear(city);
    await user.type(city, 'Ankara');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toEqual({ city: 'Ankara' });
  });

  it('shows the plate as stored after saving it in lower case', async () => {
    useProfileHandlers();
    server.use(
      http.put(`${API_BASE}/users/me/vehicle`, async ({ request }) => {
        const body = (await request.json()) as VehicleProfile;
        return HttpResponse.json({ ...body, plate: body.plate?.trim().toUpperCase() ?? null });
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));
    await user.type(await screen.findByLabelText(/Plate/), '34abc123');
    await user.click(screen.getByRole('button', { name: 'Save vehicle' }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByLabelText(/Plate/)).toHaveValue('34ABC123');
  });

  it('treats a name saved with a trailing space as saved', async () => {
    useProfileHandlers();
    let stored: Profile = { ...profile };
    server.use(
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        const body = (await request.json()) as Partial<Profile>;
        stored = { ...stored, ...body, displayName: body.displayName?.trim() ?? stored.displayName };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    const name = await screen.findByLabelText('Display name');
    await user.clear(name);
    await user.type(name, 'Ada ');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
    expect(screen.getByLabelText('Display name')).toHaveValue('Ada');
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveAttribute('aria-disabled', 'true');
    // Not `disabled`: the pressed button keeps the keyboard.
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveFocus();
  });

  it('keeps an edit made after a slow save as unsaved', async () => {
    useProfileHandlers();
    let release: () => void = () => undefined;
    const answered = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.patch(`${API_BASE}/users/me`, async ({ request }) => {
        const body = (await request.json()) as Partial<Profile>;
        await answered;
        return HttpResponse.json({ ...profile, ...body });
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    const city = await screen.findByLabelText('City (optional)');
    await user.clear(city);
    await user.type(city, 'Ankara');
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(await screen.findByRole('button', { name: 'Saving…' })).toHaveAttribute('aria-busy', 'true');
    release();
    await screen.findByText('Saved.');
    await user.type(screen.getByLabelText('City (optional)'), ' Merkez');

    expect(screen.getByLabelText('City (optional)')).toHaveValue('Ankara Merkez');
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save profile' })).not.toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps a shown field message through a background refresh', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    await user.clear(await screen.findByLabelText('Display name'));
    await user.click(screen.getByRole('button', { name: 'Save profile' }));
    expect(
      await screen.findByText('Your display name can be changed but not removed.'),
    ).toBeInTheDocument();

    server.use(
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json({ ...profile, city: 'Ankara' })),
    );
    await runtime.queryClient.refetchQueries({ queryKey: ['me', 'profile'] });
    await waitFor(() => expect(screen.getByLabelText('City (optional)')).toHaveValue('Ankara'));

    expect(screen.getByText('Your display name can be changed but not removed.')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Test Driver')).not.toBeInTheDocument();
  });

  it('explains a too long phone number and plate in Turkish before sending', async () => {
    await withLocale('tr');
    useProfileHandlers();
    const sent: string[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me`, () => {
        sent.push('profile');
        return HttpResponse.json(profile);
      }),
      http.put(`${API_BASE}/users/me/vehicle`, () => {
        sent.push('vehicle');
        return HttpResponse.json(emptyVehicle);
      }),
      http.get(`${API_BASE}/users/me/preferences`, () =>
        HttpResponse.json({ ...preferences, preferredLocale: 'tr' }),
      ),
    );
    renderProfile();
    const user = userEvent.setup();

    const phone = await screen.findByRole('textbox', { name: 'Telefon numarası (isteğe bağlı)' });
    expect(phone).toHaveAccessibleDescription('Başta isteğe bağlı + ve 8–15 rakam. Boşluk, -, ., ( ve ) yok sayılır.');
    await user.type(phone, '1'.repeat(33));
    await user.click(screen.getByRole('button', { name: 'Profili kaydet' }));
    expect(await screen.findByText('Telefon numarası en fazla 32 karakter olabilir')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Araç' }));
    await user.type(await screen.findByRole('textbox', { name: /^Plaka/ }), 'A'.repeat(17));
    await user.click(screen.getByRole('button', { name: 'Aracı kaydet' }));
    expect(await screen.findByText('Plaka: en fazla 16 karakter olabilir.')).toBeInTheDocument();

    expect(sent).toEqual([]);
    expect(screen.queryByText(/must be|characters/)).not.toBeInTheDocument();
  });

  it('ties a refused vehicle type to the type group and announces it', async () => {
    useProfileHandlers();
    const sent: string[] = [];
    server.use(
      http.put(`${API_BASE}/users/me/vehicle`, () => {
        sent.push('vehicle');
        return HttpResponse.json(emptyVehicle);
      }),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('tab', { name: 'Vehicle' }));
    // Only a changed page can send an unknown type; the schema still refuses it.
    const sedan = await screen.findByRole<HTMLInputElement>('radio', { name: /Sedan/ });
    await user.click(sedan);
    sedan.value = 'BOAT';
    await user.click(screen.getByRole('button', { name: 'Save vehicle' }));

    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent('Vehicle type: check this value.');
    const group = screen.getByRole('radiogroup', { name: 'Vehicle type' });
    expect(group).toHaveAttribute('aria-invalid', 'true');
    expect(group).toHaveAccessibleDescription('Vehicle type: check this value.');
    expect(sent).toEqual([]);
  });

  // A photo that the automatic check refused has no appeal, and a deletion can be asked for by e-mail only.
  it('says where to write for help and links the terms and the privacy policy (PG-10)', async () => {
    useProfileHandlers();
    renderProfile();

    expect(await screen.findByRole('heading', { name: 'Help and contact' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: SUPPORT_CONTACT_EMAIL })).toHaveAttribute(
      'href',
      `mailto:${SUPPORT_CONTACT_EMAIL}`,
    );
    for (const [name, href] of [
      ['Terms', 'https://parkio.dev/terms/'],
      ['Privacy Policy', 'https://parkio.dev/privacy/'],
    ] as const) {
      const link = screen.getByRole('link', { name });
      expect(link).toHaveAttribute('href', href);
      expect(link).toHaveAttribute('hreflang', 'en');
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    }
  });

  // D-D5: nothing uses the phone number, so a profile without it lacks nothing.
  it('marks the phone number and the city as optional and calls no profile incomplete (PG-14)', async () => {
    useProfileHandlers();
    renderProfile();

    const phone = await screen.findByRole('textbox', { name: 'Phone number (optional)' });
    expect(phone).toHaveValue('');
    expect(screen.getByRole('textbox', { name: 'City (optional)' })).toHaveValue('Istanbul');
    expect(screen.queryByText(/Profile basics|Still missing|\d\/3/)).not.toBeInTheDocument();
  });

  it('offers no profile save while nothing was changed', async () => {
    useProfileHandlers();
    renderProfile();

    await screen.findByLabelText('Phone number (optional)');
    expect(screen.getByRole('button', { name: 'Save profile' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('offers the language in the first profile section, once, and saves only the language', async () => {
    useProfileHandlers();
    const bodies: unknown[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        bodies.push(body);
        stored = { ...stored, ...body };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile();
    const user = userEvent.setup();
    vi.mocked(showSuccess).mockClear();

    const group = await screen.findByRole('radiogroup', { name: 'Preferred language' });
    expect(within(group).getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true');
    await user.click(within(group).getByRole('radio', { name: 'Türkçe' }));

    await waitFor(() => expect(bodies).toEqual([{ preferredLocale: 'tr' }]));
    expect(await screen.findByRole('radio', { name: 'Türkçe' })).toHaveAttribute('aria-checked', 'true');
    // The page itself has changed language, which says enough.
    await waitFor(() =>
      expect(runtime.queryClient.getQueryData<UserPreference>(meKeys.preferences())?.preferredLocale).toBe('tr'),
    );
    expect(showSuccess).not.toHaveBeenCalled();
    await user.click(screen.getByRole('tab', { name: 'Bildirimler' }));
    expect(await screen.findByRole('checkbox', { name: 'Anlık bildirimler' })).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument();
  });

  it('stays in the language chosen last when an earlier choice is answered late', async () => {
    useProfileHandlers();
    const sent: unknown[] = [];
    const answers: (() => void)[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        sent.push(body.preferredLocale);
        stored = { ...stored, ...body };
        const answer = stored;
        await new Promise<void>((resolve) => answers.push(resolve));
        return HttpResponse.json(answer);
      }),
    );
    renderProfile();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: 'Türkçe' }));
    await waitFor(() => expect(sent).toEqual(['tr']));
    await user.click(await screen.findByRole('radio', { name: 'English' }));
    // This section shows the page in the language of the stored preferences.
    await user.click(await screen.findByRole('tab', { name: 'Notifications' }));
    expect(await screen.findByRole('checkbox', { name: 'Push notifications' })).toBeInTheDocument();
    const shown: string[] = [];
    const record = (language: string) => shown.push(language);
    i18n.on('languageChanged', record);
    onTestFinished(() => i18n.off('languageChanged', record));
    expect(sent).toEqual(['tr']);

    answers[0]!();
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(1));
    // Time for the page to follow that answer, were it to.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(shown).toEqual([]);

    // Sent only now: two at once could be stored in the wrong order.
    await waitFor(() => expect(sent).toEqual(['tr', 'en']));
    answers[1]!();
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(0));
    expect(shown).toEqual([]);
    expect(runtime.queryClient.getQueryData<UserPreference>(meKeys.preferences())?.preferredLocale).toBe('en');
  });

  it('follows the stored language again once the choice made here is saved', async () => {
    useProfileHandlers();
    useStoredPreferences();
    renderProfile();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: 'Türkçe' }));
    await user.click(await screen.findByRole('tab', { name: 'Bildirimler' }));
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(0));

    // Chosen on another device since.
    act(() => runtime.queryClient.setQueryData(meKeys.preferences(), { ...preferences, preferredLocale: 'en' }));

    expect(await screen.findByRole('checkbox', { name: 'Push notifications' })).toBeInTheDocument();
  });

  it('sends the first and the last language of a held arrow key, not the ones in between', async () => {
    useProfileHandlers();
    const sent: unknown[] = [];
    const answers: (() => void)[] = [];
    server.use(
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        sent.push(body.preferredLocale);
        await new Promise<void>((resolve) => answers.push(resolve));
        return HttpResponse.json({ ...preferences, ...body });
      }),
    );
    renderProfile();
    const user = userEvent.setup();
    (await screen.findByRole('radio', { name: 'English' })).focus();
    await user.keyboard('{ArrowRight>7/}');
    await waitFor(() => expect(sent).toHaveLength(1));
    answers[0]!();

    await waitFor(() => expect(sent).toEqual(['tr', 'tr']));
    // The ones left out leave the stored preferences alone.
    expect(runtime.queryClient.getQueryData<UserPreference>(meKeys.preferences())?.preferredLocale).toBe('tr');
    answers[1]!();
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(0));
    expect(await screen.findByRole('radio', { name: 'Türkçe' })).toHaveAttribute('aria-checked', 'true');
  });

  it('does not show "Saved." again for an unsaved switch after a language switch', async () => {
    useProfileHandlers();
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        stored = { ...stored, ...((await request.json()) as Partial<UserPreference>) };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile({ initialEntries: ['/profile?section=notifications'] });
    const user = userEvent.setup();

    const toggle = await screen.findByRole('checkbox', { name: 'Push notifications' });
    await user.click(toggle);
    await user.click(screen.getByRole('button', { name: 'Save preferences' }));
    expect(await screen.findByText('Saved.')).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
    // The language lives in the first section now (E2E-WA-40).
    await user.click(screen.getByRole('tab', { name: 'Profile & Account' }));
    await user.click(await screen.findByRole('radio', { name: 'Türkçe' }));
    await user.click(screen.getByRole('tab', { name: 'Bildirimler' }));

    await waitFor(() => expect(stored.preferredLocale).toBe('tr'));
    expect(await screen.findByRole('checkbox', { name: 'Anlık bildirimler' })).not.toBeChecked();
    expect(screen.queryByText('Kaydedildi.')).not.toBeInTheDocument();
    expect(stored.notificationsEnabled).toBe(false);
  });

  it('saves only the language when it is switched and does not call the other edits saved', async () => {
    useProfileHandlers();
    const bodies: unknown[] = [];
    let stored: UserPreference = { ...preferences };
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(stored)),
      http.patch(`${API_BASE}/users/me/preferences`, async ({ request }) => {
        const body = (await request.json()) as Partial<UserPreference>;
        bodies.push(body);
        stored = { ...stored, ...body };
        return HttpResponse.json(stored);
      }),
    );
    renderProfile({ initialEntries: ['/profile?section=notifications'] });
    const user = userEvent.setup();

    await user.click(await screen.findByRole('checkbox', { name: 'Push notifications' }));
    await user.click(screen.getByRole('tab', { name: 'Profile & Account' }));
    await user.click(await screen.findByRole('radio', { name: 'Türkçe' }));
    await user.click(screen.getByRole('tab', { name: 'Bildirimler' }));

    await waitFor(() => expect(bodies).toEqual([{ preferredLocale: 'tr' }]));
    expect(screen.queryByText('Kaydedildi.')).not.toBeInTheDocument();
    expect(screen.queryByText('Saved.')).not.toBeInTheDocument();
    expect(await screen.findByRole('checkbox', { name: 'Anlık bildirimler' })).toBeChecked();
  });

  it('shows a saved confirmation after saving preferences', async () => {
    useProfileHandlers();
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Notifications' }));
    await user.click(await screen.findByRole('button', { name: 'Save preferences' }));

    expect(await screen.findByText('Saved.')).toBeInTheDocument();
  });

  it('saves Smart Return settings with a home area and schedules today', async () => {
    useProfileHandlers();
    server.use(
      http.get(GEOCODING_URL, () =>
        HttpResponse.json({
          results: [geocodeResult({ id: 'konak', primary: 'Konak', secondary: 'İzmir', lat: 38.4187, lng: 27.1283 })],
        }),
      ),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: /Enable Smart Return/ }));
    await user.type(await screen.findByLabelText('Home area'), 'Konak');
    await user.click(await screen.findByRole('option', { name: /Konak/ }));
    await user.click(screen.getByRole('button', { name: 'Turn on Smart Return' }));

    expect(await screen.findByRole('button', { name: 'Yes, driving' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Not by car' })).toBeEnabled();
  });

  it('opens Smart Return directly from the notification deeplink', async () => {
    useProfileHandlers(emptyVehicle, enabledSmartReturn);
    renderProfile({ initialEntries: ['/profile?section=smart-return'] });

    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
    expect(screen.getByText('Are you driving today?')).toBeInTheDocument();
  });

  it('shows Parking History in the settings rail and opens via section query', async () => {
    useProfileHandlers();
    renderProfile({ initialEntries: ['/profile?section=parking-history'] });

    expect(await screen.findByRole('tab', { name: 'Parking history' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Parking history' })).toBeInTheDocument();
    expect(screen.getByText('No parking history yet')).toBeInTheDocument();
    expect(screen.queryByText('Are you driving today?')).not.toBeInTheDocument();
  });

  // #684: saved places belong to the Smart Parking Assistant.
  it('lists Saved places only with the assistant, and opens it via section query', async () => {
    useProfileHandlers();
    server.use(
      http.get(`${API_BASE}/places/saved`, () => HttpResponse.json({ items: [] })),
      http.get(`${API_BASE}/places/favourites/destinations`, () => HttpResponse.json({ items: [] })),
      http.get(`${API_BASE}/places/favourites/parking`, () => HttpResponse.json({ items: [] })),
      http.get(`${API_BASE}/places/recents/destinations`, () => HttpResponse.json({ items: [] })),
      http.get(`${API_BASE}/places/recents/parking`, () => HttpResponse.json({ items: [] })),
    );
    const view = renderProfile({ savedPlacesEnabled: true, initialEntries: ['/profile?section=saved-places'] });

    expect(await screen.findByRole('tab', { name: 'Saved places' })).toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Saved places' })).toBeInTheDocument();
    expect(await screen.findAllByText('Not set yet')).toHaveLength(2);

    view.unmount();
    renderProfile({ savedPlacesEnabled: false });
    await screen.findByLabelText('Display name');
    expect(screen.queryByRole('tab', { name: 'Saved places' })).not.toBeInTheDocument();
  });

  it('keeps Smart Return section available alongside Parking History', async () => {
    useProfileHandlers(emptyVehicle, enabledSmartReturn);
    renderProfile();
    const user = userEvent.setup();

    expect(screen.getByRole('tab', { name: 'Smart Return' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Parking history' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Parking history' }));
    expect(await screen.findByText('No parking history yet')).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
  });

  it('driving today opens the return time flow and saving updates the current plan', async () => {
    // The plan must be later today, so pin the wall clock to a morning (#717). Only Date is faked.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 30, 7, 0, 0));
    useProfileHandlers(emptyVehicle, enabledSmartReturn);
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: 'Yes, driving' }));
    expect(screen.getByLabelText('Expected return time')).toBeInTheDocument();
    await user.clear(screen.getByLabelText('Expected return time'));
    await user.type(screen.getByLabelText('Expected return time'), '09:00');
    await user.click(screen.getByRole('button', { name: "Save today's plan" }));

    expect(await screen.findByText("Today's Smart Return is active")).toBeInTheDocument();
  });

  it('not-by-car updates the Smart Return today state', async () => {
    useProfileHandlers(emptyVehicle, enabledSmartReturn);
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: 'Not by car' }));

    expect(await screen.findByText('No Smart Return scheduled today.')).toBeInTheDocument();
  });

  it('cancel today clears the current Smart Return plan', async () => {
    server.use(
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me`, () => HttpResponse.json(profile)),
      http.get(`${API_BASE}/users/me/stats`, () => HttpResponse.json(stats)),
      http.get(`${API_BASE}/users/me/preferences`, () => HttpResponse.json(preferences)),
      http.get(`${API_BASE}/users/me/smart-return`, () =>
        HttpResponse.json({
          ...smartReturn,
          enabled: true,
          homeLatitude: 38.4237,
          homeLongitude: 27.1428,
          todayStatus: 'LEFT_BY_CAR',
          todayExpectedReturnAt: '2026-06-28T20:00:00Z',
        }),
      ),
      http.post(`${API_BASE}/users/me/smart-return/today/cancel`, () =>
        HttpResponse.json({
          ...smartReturn,
          enabled: true,
          homeLatitude: 38.4237,
          homeLongitude: 27.1428,
          todayStatus: 'CANCELLED',
          todayExpectedReturnAt: null,
        }),
      ),
      http.get(`${API_BASE}/users/me/vehicle`, () => HttpResponse.json(emptyVehicle)),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: 'Cancel' }));

    expect(await screen.findByText('Are you driving today?')).toBeInTheDocument();
    expect(screen.queryByText("Today's Smart Return is active")).not.toBeInTheDocument();
  });

  it('selects a Smart Return home area from geocoding suggestions', async () => {
    useProfileHandlers();
    server.use(
      http.get(GEOCODING_URL, () =>
        HttpResponse.json({
          results: [
            geocodeResult({ id: 'konak', primary: 'Konak', secondary: 'İzmir', lat: 38.4187, lng: 27.1283 }),
            geocodeResult({ id: 'alsancak', primary: 'Alsancak', secondary: 'Konak, İzmir', lat: 38.438, lng: 27.141 }),
            geocodeResult({ id: 'karsiyaka', primary: 'Karşıyaka', secondary: 'İzmir', lat: 38.462, lng: 27.114 }),
            geocodeResult({
              id: 'vali-nevzat',
              primary: 'Vali Nevzat Ayaz Lisesi',
              secondary: 'Karşıyaka, İzmir',
              lat: 38.461,
              lng: 27.102,
            }),
          ],
        }),
      ),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: /Enable Smart Return/ }));
    await user.type(await screen.findByLabelText('Home area'), 'Konak');
    const options = await screen.findAllByRole('option', { name: /Konak/ });
    await user.click(options[0]);

    // No raw coordinates are ever shown — only the area's name, not called saved before it is.
    expect(await screen.findByText('İzmir')).toBeInTheDocument();
    expect(screen.getByText('Not saved yet')).toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Home latitude')).not.toBeInTheDocument();
  });

  it('shows an empty Smart Return home search state without treating it as an error', async () => {
    useProfileHandlers();
    server.use(http.get(GEOCODING_URL, () => HttpResponse.json({ results: [] })));
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: /Enable Smart Return/ }));
    await user.type(await screen.findByLabelText('Home area'), 'zzqqww');

    expect(await screen.findByText('No places found')).toBeInTheDocument();
    expect(screen.queryByText('Could not load suggestions')).not.toBeInTheDocument();
  });

  it('shows an error only when Smart Return home search fails', async () => {
    useProfileHandlers();
    server.use(http.get(GEOCODING_URL, () => new HttpResponse(null, { status: 500 })));
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
    await user.click(await screen.findByRole('button', { name: /Enable Smart Return/ }));
    await user.type(await screen.findByLabelText('Home area'), 'Konak');

    expect(await screen.findByText('Could not load suggestions')).toBeInTheDocument();
  });

  it('keeps the Smart Return today prompt usable at 360px width', async () => {
    useProfileHandlers(emptyVehicle, enabledSmartReturn);
    window.innerWidth = 360;
    window.dispatchEvent(new Event('resize'));
    renderProfile();
    const user = userEvent.setup();

    await user.click(screen.getByRole('tab', { name: 'Smart Return' }));

    expect(await screen.findByText('Are you driving today?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Yes, driving' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not by car' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Yes, driving' }));
    expect(screen.getByLabelText('Expected return time')).toBeInTheDocument();
  });

  it('hides Smart Return when the feature flag is off', async () => {
    useProfileHandlers();
    renderProfile({ smartReturnEnabled: false });

    expect(await screen.findByLabelText('Display name')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Smart Return' })).not.toBeInTheDocument();
  });

  it('renders a sign out button', async () => {
    useProfileHandlers();
    renderProfile();

    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('logs out all devices after confirmation', async () => {
    useProfileHandlers();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    let called = false;
    server.use(
      http.post(`${API_BASE}/auth/logout-all`, () => {
        called = true;
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Sign out of all devices' }));

    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(called).toBe(true);
    expect(showSuccess).toHaveBeenCalledWith('Signed out of all devices.');
    confirm.mockRestore();
  });

  it('changes password and redirects to login', async () => {
    useProfileHandlers();
    let body: { currentPassword: string; newPassword: string } | null = null;
    server.use(
      http.post(`${API_BASE}/auth/change-password`, async ({ request }) => {
        body = (await request.json()) as { currentPassword: string; newPassword: string };
        return new HttpResponse(null, { status: 204 });
      }),
      http.post(`${API_BASE}/auth/logout`, () => new HttpResponse(null, { status: 204 })),
    );
    renderProfile();
    const user = userEvent.setup();

    await user.type(await screen.findByLabelText('Current password'), 'OldStrong123');
    await user.type(screen.getByLabelText('New password'), 'FreshStrong123');
    await user.type(screen.getByLabelText('Confirm new password'), 'FreshStrong123');
    await user.click(screen.getByRole('button', { name: /Change password/ }));

    expect(await screen.findByText('Login page')).toBeInTheDocument();
    expect(body).toEqual({ currentPassword: 'OldStrong123', newPassword: 'FreshStrong123' });
  });

  // #680: a radius drops a zero decimal ("2 km", not "2,0 km"), and Turkish takes the decimal comma.
  it.each([
    [1960, '2 km'],
    [1500, '1,5 km'],
    [800, '800 m'],
  ])('writes a %i m search distance as "%s" in Turkish, a stored one among the choices', async (meters, label) => {
    await withLocale('tr');
    useProfileHandlers();
    server.use(
      http.get(`${API_BASE}/users/me/preferences`, () =>
        HttpResponse.json({ ...preferences, preferredRadiusMeters: meters, preferredLocale: 'tr' }),
      ),
    );
    renderProfile({ smartReturnEnabled: true, initialEntries: ['/profile?section=smart-return'] });

    const group = await screen.findByRole('radiogroup', { name: 'Akıllı Dönüş arama mesafesi' });
    expect(within(group).getByRole('radio', { name: label })).toHaveAttribute('aria-checked', 'true');
  });

  describe('Smart Return check on an open page (E2E-WC-28)', () => {
    // Return 18:30 with a 15-minute lead: the server checks at 18:15.
    const plan: SmartReturnSettings = {
      ...enabledSmartReturn,
      lastPromptDate: '2026-11-29',
      todayStatus: 'LEFT_BY_CAR',
      todayExpectedReturnAt: new Date(2026, 10, 29, 18, 30).toISOString(),
      todayDate: '2026-11-29',
    };
    const completed = { ...plan, todayReturnCheckCompletedAt: new Date(2026, 10, 29, 18, 15, 40).toISOString() };

    beforeEach(() => {
      // Timers advance with real time too, so MSW, user-event and findBy keep working.
      vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      vi.setSystemTime(new Date(2026, 10, 29, 18, 10, 0));
    });

    function useServedSettings(initial: SmartReturnSettings) {
      const state = { answer: initial, reads: 0 };
      useProfileHandlers(emptyVehicle, initial);
      server.use(
        http.get(`${API_BASE}/users/me/smart-return`, () => {
          state.reads += 1;
          return HttpResponse.json(state.answer);
        }),
      );
      return state;
    }

    it('asks again shortly after the check time and then says the check ran', async () => {
      const api = useServedSettings(plan);
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });
      expect(await screen.findByText("Today's Smart Return is active")).toBeInTheDocument();
      const readsAtLoad = api.reads;

      await vi.advanceTimersByTimeAsync(4 * 60_000);
      expect(api.reads).toBe(readsAtLoad);

      api.answer = completed;
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(await screen.findByText('We checked parking near home')).toBeInTheDocument();
      expect(api.reads).toBe(readsAtLoad + 1);
    });

    it('stops after a bounded number of asks when the check has not completed', async () => {
      const api = useServedSettings(plan);
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });
      expect(await screen.findByText("Today's Smart Return is active")).toBeInTheDocument();
      const readsAtLoad = api.reads;

      await vi.advanceTimersByTimeAsync(30 * 60_000);
      expect(api.reads).toBe(readsAtLoad + 3);
      expect(screen.getByText("Today's Smart Return is active")).toBeInTheDocument();
    });
  });

  describe('Smart Return across the local day boundary (#717)', () => {
    // The plan of the 29th, as fetched that evening. Device-local times throughout.
    const plan29th: SmartReturnSettings = {
      ...enabledSmartReturn,
      lastPromptDate: '2026-11-29',
      todayStatus: 'LEFT_BY_CAR',
      todayExpectedReturnAt: new Date(2026, 10, 29, 18, 30).toISOString(),
      todayDate: '2026-11-29',
    };

    // Only Date is faked: timers, user-event and MSW keep real time.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
    });

    it("opened from the notification the next morning, asks about today instead of yesterday's plan", async () => {
      vi.setSystemTime(new Date(2026, 10, 30, 8, 0, 0));
      // Settings cached before midnight still hold the plan of the 29th.
      useProfileHandlers(emptyVehicle, plan29th);
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });

      expect(await screen.findByText('Are you driving today?')).toBeInTheDocument();
      expect(screen.queryByText("Today's Smart Return is active")).not.toBeInTheDocument();
    });

    it('says the return check ran, and when, once the server completed it', async () => {
      vi.setSystemTime(new Date(2026, 10, 29, 18, 40, 0));
      useProfileHandlers(emptyVehicle, {
        ...plan29th,
        todayReturnCheckCompletedAt: new Date(2026, 10, 29, 18, 15, 30).toISOString(),
        todayNotificationSentAt: new Date(2026, 10, 29, 18, 15, 31).toISOString(),
      });
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });

      expect(await screen.findByText('We checked parking near home')).toBeInTheDocument();
      expect(screen.getByText('Checked')).toBeInTheDocument();
      expect(screen.getByText('Checked at')).toBeInTheDocument();
      // Both clock texts use the app language (English here), whatever the browser's language is.
      expect(screen.getByText('06:15 PM')).toBeInTheDocument();
      expect(screen.getByText(/We sent you a notification at/)).toBeInTheDocument();
      expect(screen.queryByText("Today's Smart Return is active")).not.toBeInTheDocument();
      expect(screen.queryByText("We'll check around")).not.toBeInTheDocument();
    });

    it('says that no spot was free when the check ended without a notification (PG-12)', async () => {
      vi.setSystemTime(new Date(2026, 10, 29, 18, 40, 0));
      useProfileHandlers(emptyVehicle, {
        ...plan29th,
        todayReturnCheckCompletedAt: new Date(2026, 10, 29, 18, 15, 30).toISOString(),
      });
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });

      expect(await screen.findByText('We checked parking near home')).toBeInTheDocument();
      expect(screen.getByText('There was no free spot near your home at that time.')).toBeInTheDocument();
      expect(screen.queryByText(/We sent you a notification at/)).not.toBeInTheDocument();
    });

    // More than an hour after the planned return the server ends the check without looking.
    it('says that it could not look when the check came too late (PG-12)', async () => {
      vi.setSystemTime(new Date(2026, 10, 29, 20, 0, 0));
      useProfileHandlers(emptyVehicle, {
        ...plan29th,
        todayReturnCheckCompletedAt: new Date(2026, 10, 29, 19, 31, 0).toISOString(),
      });
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });

      expect(await screen.findByText("Today's check could not be made in time.")).toBeInTheDocument();
      expect(screen.getByText('Not checked')).toBeInTheDocument();
      expect(screen.queryByText(/checked parking|no free spot|^Checked/)).not.toBeInTheDocument();
      expect(screen.queryByText("We'll check around")).not.toBeInTheDocument();
    });

    it('promises one look around home before the setup, not a free spot (PG-12)', async () => {
      vi.setSystemTime(new Date(2026, 10, 29, 12, 0, 0));
      useProfileHandlers();
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });

      expect(
        await screen.findByText(
          'It looks around your home once, shortly before you get back. If no spot is free at that moment, you get no notification.',
        ),
      ).toBeInTheDocument();
      expect(screen.queryByText(/spot is waiting/)).not.toBeInTheDocument();
    });

    it('rolls an open card over to the new day at local midnight', async () => {
      vi.setSystemTime(new Date(2026, 10, 29, 23, 59, 59));
      useProfileHandlers(emptyVehicle, plan29th);
      renderProfile({ initialEntries: ['/profile?section=smart-return'] });
      expect(await screen.findByText("Today's Smart Return is active")).toBeInTheDocument();

      // The card's midnight timer is real and due in about a second.
      vi.setSystemTime(new Date(2026, 10, 30, 0, 0, 1));

      expect(
        await screen.findByText('Are you driving today?', undefined, { timeout: 3_000 }),
      ).toBeInTheDocument();
      expect(screen.queryByText("Today's Smart Return is active")).not.toBeInTheDocument();
    });
  });

  describe('Smart Return with the time as user-service writes it (#675)', () => {
    // user-service serializes LocalTime as ISO "HH:mm:ss".
    const serverSettings: SmartReturnSettings = { ...enabledSmartReturn, defaultReturnTime: '18:30:00' };

    // Today's plan must be later than now, so pin the wall clock to a morning: 18:30 is then always
    // ahead, whenever CI runs. Only Date is faked; timers, user-event and MSW keep real time.
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date(2026, 10, 30, 7, 0, 0));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    function captureSettingsSaves() {
      const saves: Array<Partial<SmartReturnSettings>> = [];
      server.use(
        http.put(`${API_BASE}/users/me/smart-return/settings`, async ({ request }) => {
          const body = (await request.json()) as Partial<SmartReturnSettings>;
          saves.push(body);
          return HttpResponse.json({ ...serverSettings, ...body, defaultReturnTime: `${body.defaultReturnTime}:00` });
        }),
      );
      return saves;
    }

    it('loads "18:30:00" and saves the settings without retyping the time', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      const saves = captureSettingsSaves();
      renderProfile();
      const user = userEvent.setup();

      await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
      await user.click(await screen.findByRole('button', { name: 'Smart Return settings' }));
      expect(screen.getByLabelText('When do you usually head home?')).toHaveValue('18:30');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() =>
        expect(saves).toEqual([expect.objectContaining({ enabled: true, defaultReturnTime: '18:30' })]),
      );
      expect(screen.queryByText('Use HH:mm time')).not.toBeInTheDocument();
      expect(screen.queryByText('We could not save your settings. Please try again.')).not.toBeInTheDocument();
    });

    /** user-service with `clearHome` (#893) clears the home; `honoursClear: false` is an older one. */
    function captureClearableSaves({ honoursClear = true } = {}) {
      vi.mocked(showSuccess).mockClear();
      vi.mocked(showError).mockClear();
      const saves: unknown[] = [];
      server.use(
        http.put(`${API_BASE}/users/me/smart-return/settings`, async ({ request }) => {
          const body = (await request.json()) as { enabled?: boolean; clearHome?: boolean };
          saves.push(body);
          const cleared =
            body.clearHome && honoursClear ? { homeLatitude: null, homeLongitude: null, homeLabel: null } : {};
          return HttpResponse.json({ ...serverSettings, enabled: body.enabled ?? true, ...cleared });
        }),
      );
      return saves;
    }

    async function openSettings() {
      renderProfile();
      const user = userEvent.setup();
      await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
      await user.click(await screen.findByRole('button', { name: 'Smart Return settings' }));
      return user;
    }

    it('keeps the home area when Smart Return is turned off', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      const saves = captureClearableSaves();
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Turn off Smart Return' }));

      await waitFor(() => expect(saves).toEqual([{ enabled: false }]));
      // Off, with the home still stored: the only way to delete it is still offered.
      expect(await screen.findByRole('button', { name: 'Delete saved home area' })).toBeInTheDocument();
    });

    it('deletes the saved home area only after confirmation', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      const saves = captureClearableSaves();
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      const dialog = await screen.findByRole('dialog', { name: 'Delete your saved home area?' });
      expect(within(dialog).getByText(/Smart Return is turned off/)).toBeInTheDocument();
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(saves).toEqual([]);

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      await user.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
      );

      await waitFor(() => expect(saves).toEqual([{ enabled: false, clearHome: true }]));
      await waitFor(() => expect(screen.queryByText('Konak')).not.toBeInTheDocument());
      expect(showSuccess).toHaveBeenCalledWith('Your saved home area was deleted.');
      expect(screen.queryByRole('button', { name: 'Delete saved home area' })).not.toBeInTheDocument();
    });

    it('moves focus to the Smart Return heading after the home is deleted', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      captureClearableSaves();
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

      await waitFor(() =>
        expect(screen.getByRole('heading', { level: 2, name: 'Smart Return' })).toHaveFocus(),
      );
    });

    it('gives focus back to the delete button when the home was not deleted', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      captureClearableSaves({ honoursClear: false });
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

      await waitFor(() => expect(showError).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Delete saved home area' })).toHaveFocus(),
      );
    });

    it('gives focus back to the delete button when the delete request fails', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      captureClearableSaves();
      server.use(
        http.put(`${API_BASE}/users/me/smart-return/settings`, () =>
          HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Internal error'), { status: 500 }),
        ),
      );
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

      await waitFor(() => expect(showError).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Delete saved home area' })).toHaveFocus(),
      );
    });

    // The answer comes before React renders the button enabled again. That mostly takes less than a frame, but
    // a frame that was just about to come still finds it disabled, and a disabled button takes no focus.
    it.each([
      ['the delete request fails', () => HttpResponse.json(apiErrorBody('INTERNAL_ERROR', 'Internal error'), { status: 500 })],
      ['the home was not deleted', () => HttpResponse.json({ ...serverSettings, enabled: false })],
    ])('gives focus back to the delete button when a frame comes before it is enabled again: %s', async (_why, answer) => {
      useProfileHandlers(emptyVehicle, serverSettings);
      captureClearableSaves();
      server.use(
        http.put(`${API_BASE}/users/me/smart-return/settings`, () => {
          vi.spyOn(window, 'requestAnimationFrame').mockImplementationOnce((callback) => {
            queueMicrotask(() => callback(performance.now()));
            return 0;
          });
          return answer();
        }),
      );
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));

      await waitFor(() => expect(showError).toHaveBeenCalled());
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Delete saved home area' })).toHaveFocus(),
      );
    });

    it('does not report a deletion the server did not make', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      captureClearableSaves({ honoursClear: false });
      const user = await openSettings();

      await user.click(screen.getByRole('button', { name: 'Delete saved home area' }));
      await user.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
      );

      await waitFor(() =>
        expect(showError).toHaveBeenCalledWith(
          'Your home area could not be deleted; the server may not support this yet. Please try again later.',
        ),
      );
      expect(showSuccess).not.toHaveBeenCalledWith('Your saved home area was deleted.');
    });

    it('offers no deletion when no home area is stored', async () => {
      useProfileHandlers(emptyVehicle, smartReturn);
      renderProfile();
      const user = userEvent.setup();

      await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
      await user.click(await screen.findByRole('button', { name: 'Enable Smart Return' }));
      expect(await screen.findByLabelText('When do you usually head home?')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Delete saved home area' })).not.toBeInTheDocument();
    });

    it('edits the loaded time and saves the new one', async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      const saves = captureSettingsSaves();
      renderProfile();
      const user = userEvent.setup();

      await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
      await user.click(await screen.findByRole('button', { name: 'Smart Return settings' }));
      await user.clear(screen.getByLabelText('When do you usually head home?'));
      await user.type(screen.getByLabelText('When do you usually head home?'), '19:15');
      await user.click(screen.getByRole('button', { name: 'Save changes' }));

      await waitFor(() => expect(saves).toEqual([expect.objectContaining({ defaultReturnTime: '19:15' })]));
    });

    it("starts today's plan from the loaded time and saves it", async () => {
      useProfileHandlers(emptyVehicle, serverSettings);
      renderProfile();
      const user = userEvent.setup();

      await user.click(screen.getByRole('tab', { name: 'Smart Return' }));
      await user.click(await screen.findByRole('button', { name: 'Yes, driving' }));
      expect(screen.getByLabelText('Expected return time')).toHaveValue('18:30');
      await user.click(screen.getByRole('button', { name: "Save today's plan" }));

      expect(await screen.findByText("Today's Smart Return is active")).toBeInTheDocument();
    });

    it('shows the form messages in Turkish', async () => {
      await withLocale('tr');
      useProfileHandlers(emptyVehicle, { ...smartReturn, defaultReturnTime: '18:30:00' });
      renderProfile();
      const user = userEvent.setup();

      await user.click(screen.getByRole('tab', { name: 'Akıllı Dönüş' }));
      await user.click(await screen.findByRole('button', { name: /Akıllı Dönüş'ü etkinleştir/ }));
      await user.clear(screen.getByLabelText(/^Genelde eve ne zaman dönersiniz\?/));
      await user.click(screen.getByRole('button', { name: "Akıllı Dönüş'ü aç" }));

      expect(await screen.findByText("Akıllı Dönüş'ü açmadan önce kayıtlı bir ev alanı seçin")).toBeInTheDocument();
      expect(screen.getByText('Saati SS:dd biçiminde girin (ör. 18:30)')).toBeInTheDocument();
      expect(screen.queryByText(/Use HH:mm time|Choose a saved home area/)).not.toBeInTheDocument();
    });
  });
});

describe('ProfilePage numbers', () => {
  it('groups the digits of the points, at the top and in the trust section', async () => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
    useProfileHandlers();
    server.use(http.get(`${API_BASE}/users/me/stats`, () => HttpResponse.json({ ...stats, totalPoints: 12_340 })));
    renderProfile({ initialEntries: ['/profile?section=trust'] });

    await waitFor(() => expect(screen.getAllByText('12,340')).toHaveLength(2));
    expect(screen.queryByText('12340')).not.toBeInTheDocument();
  });
});

describe('ProfilePage after a failed read (E2E-WE-41)', () => {
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });

  it.each([
    ['/users/me/stats', 'trust', 2],
    ['/users/me/preferences', 'notifications', 1],
    ['/users/me/vehicle', 'vehicle', 1],
  ])('offers a retry in every box that %s fills, and one press refetches it', async (path, section, boxes) => {
    useProfileHandlers();
    failNextRead(path);
    renderProfile({ initialEntries: [`/profile?section=${section}`] });

    expect(await screen.findAllByRole('button', { name: 'Try again' })).toHaveLength(boxes);
    await pressRetry();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
