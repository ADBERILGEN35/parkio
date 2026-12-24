import type { GeocodeResult, SmartReturnSettings } from '@parkio/types';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { focusTarget } from '@/components/routeFocus';
import { showError } from '@/lib/toast';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { SmartReturnCard } from './SmartReturnCard';

vi.mock('@/lib/toast', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/toast')>()),
  showError: vi.fn(),
  showSuccess: vi.fn(),
  showWarning: vi.fn(),
}));

let runtime: WebAppRuntime;

const configured: SmartReturnSettings = {
  enabled: true,
  homeLatitude: 38.4237,
  homeLongitude: 27.1428,
  homeLabel: 'Konak',
  defaultReturnTime: '18:30',
  reminderLeadMinutes: 15,
  lastPromptDate: null,
  todayStatus: 'UNKNOWN',
  todayExpectedReturnAt: null,
  todayReturnCheckCompletedAt: null,
  todayNotificationSentAt: null,
};

const alsancak: GeocodeResult = {
  id: 'alsancak',
  displayName: 'Alsancak, Konak, İzmir, Türkiye',
  primary: 'Alsancak',
  secondary: 'Konak, İzmir',
  lat: 38.438,
  lng: 27.141,
};

function useSmartReturnServer(settings: SmartReturnSettings = configured) {
  server.use(
    http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(settings)),
    http.post(`${API_BASE}/users/me/smart-return/today/left-by-car`, async ({ request }) => {
      const body = (await request.json()) as { expectedReturnAt: string };
      return HttpResponse.json({
        ...settings,
        todayStatus: 'LEFT_BY_CAR',
        todayExpectedReturnAt: body.expectedReturnAt,
      });
    }),
    http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({ results: [alsancak] })),
  );
}

function renderCard() {
  return renderWithProviders(<SmartReturnCard />, { runtime, initialEntries: ['/profile'] });
}

beforeEach(() => {
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('SmartReturnCard today', () => {
  it('takes a mistaken "Yes, driving" back from the time picker', async () => {
    useSmartReturnServer();
    renderCard();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Yes, driving' }));
    // Each view takes the pressed button away: the keyboard goes on with the first control of the next one.
    await waitFor(() => expect(screen.getByLabelText('Expected return time')).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('Expected return time')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not by car' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Yes, driving' })).toHaveFocus());
  });

  it('goes on with the view that the answer brings', async () => {
    useSmartReturnServer();
    server.use(
      http.post(`${API_BASE}/users/me/smart-return/today/not-by-car`, () =>
        HttpResponse.json({ ...configured, todayStatus: 'NOT_BY_CAR' }),
      ),
    );
    renderCard();
    const user = userEvent.setup();

    const notByCar = await screen.findByRole('button', { name: 'Not by car' });
    notByCar.focus();
    await user.keyboard('{Enter}');

    const drivingAfterAll = await screen.findByRole('button', { name: "I'm driving after all" });
    await waitFor(() => expect(drivingAfterAll).toHaveFocus());
  });

  it('goes on from the top of the card when Smart Return is turned off or on', async () => {
    let settings = configured;
    useSmartReturnServer();
    server.use(
      http.get(`${API_BASE}/users/me/smart-return`, () => HttpResponse.json(settings)),
      http.put(`${API_BASE}/users/me/smart-return/settings`, async ({ request }) => {
        settings = { ...settings, ...((await request.json()) as Partial<SmartReturnSettings>) };
        return HttpResponse.json(settings);
      }),
    );
    renderCard();
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Smart Return settings' }));
    await user.click(screen.getByRole('button', { name: 'Turn off Smart Return' }));
    const enable = await screen.findByRole('button', { name: 'Enable Smart Return' });
    const heading = screen.getByRole('heading', { name: 'Smart Return' });
    await waitFor(() => expect(heading).toHaveFocus());

    // The stored home is the first thing in the form that opens.
    await user.click(enable);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Turn on Smart Return' }));
    await screen.findByRole('region', { name: "Today's Smart Return" });
    await waitFor(() => expect(heading).toHaveFocus());
  });

  describe('after a link to it', () => {
    function followLink() {
      renderWithProviders(
        <>
          <h1>Profile</h1>
          <SmartReturnCard autoFocusToday />
        </>,
        { runtime, initialEntries: ['/profile'] },
      );
      // The page opens with the focus on its heading.
      focusTarget(screen.getByRole('heading', { level: 1 }));
    }

    it('goes on with the first action', async () => {
      useSmartReturnServer();
      followLink();

      const driving = await screen.findByRole('button', { name: 'Yes, driving' });
      await waitFor(() => expect(driving).toHaveFocus());
    });

    it('leaves the keyboard to someone who has begun to use the page', async () => {
      useSmartReturnServer();
      followLink();
      const user = userEvent.setup();

      await user.click(await screen.findByRole('button', { name: 'Yes, driving' }));
      const time = screen.getByLabelText('Expected return time');
      await waitFor(() => expect(time).toHaveFocus());
      // The link moves the focus after 350 ms.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(time).toHaveFocus();
    });
  });

  it('clears the error of a failed "Not by car" once a plan is saved', async () => {
    // The plan must be later today, so pin the wall clock to a morning. Only Date is faked.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 30, 7, 0, 0));
    useSmartReturnServer();
    server.use(
      http.post(`${API_BASE}/users/me/smart-return/today/not-by-car`, () =>
        HttpResponse.json(apiErrorBody('SERVICE_UNAVAILABLE', 'Server message.'), { status: 503 }),
      ),
    );
    renderCard();
    const user = userEvent.setup();
    const today = await screen.findByRole('region', { name: "Today's Smart Return" });

    await user.click(within(today).getByRole('button', { name: 'Not by car' }));
    expect(await within(today).findByText(/SERVICE_UNAVAILABLE/)).toBeInTheDocument();

    await user.click(within(today).getByRole('button', { name: 'Yes, driving' }));
    const time = within(today).getByLabelText('Expected return time');
    await user.clear(time);
    await user.type(time, '09:00');
    await user.click(within(today).getByRole('button', { name: "Save today's plan" }));

    expect(await within(today).findByText("Today's Smart Return is active")).toBeInTheDocument();
    expect(within(today).queryByText(/SERVICE_UNAVAILABLE/)).not.toBeInTheDocument();
  });
});

describe('SmartReturnCard after a failure', () => {
  const planned: SmartReturnSettings = { ...configured, todayStatus: 'LEFT_BY_CAR', todayExpectedReturnAt: '2026-11-30T09:00:00Z' };

  const actions = [
    { action: 'not by car', settings: configured, press: ['Not by car'], says: "We could not update today's plan. Please try again." },
    { action: 'a plan', settings: configured, press: ['Yes, driving', "Save today's plan"], says: 'We could not save your plan. Please try again.' },
    { action: 'no plan any more', settings: planned, press: ['Cancel'], says: "We could not cancel today's reminder. Please try again." },
    { action: 'the settings', settings: configured, press: ['Smart Return settings', 'Save changes'], says: 'We could not save your settings. Please try again.' },
  ];

  beforeEach(() => {
    // The proposed time of a plan must be later today. Only Date is faked.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 30, 7, 0, 0));
    vi.mocked(showError).mockClear();
  });

  it.each(actions)('tells it once, in the card: $action', async ({ settings, press, says }) => {
    useSmartReturnServer(settings);
    const lost = () => HttpResponse.error();
    server.use(
      http.post(`${API_BASE}/users/me/smart-return/today/:answer`, lost),
      http.put(`${API_BASE}/users/me/smart-return/settings`, lost),
    );
    renderCard();
    const user = userEvent.setup();

    for (const name of press) await user.click(await screen.findByRole('button', { name }));

    expect(await screen.findByRole('alert')).toHaveTextContent(says);
    expect(showError).not.toHaveBeenCalled();
  });

  it.each(actions)('tells it in a message once the card was left: $action', async ({ settings, press, says }) => {
    useSmartReturnServer(settings);
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    const refused = async () => {
      await released;
      return HttpResponse.json(apiErrorBody('RATE_LIMITED', 'No.'), { status: 429, headers: { 'Retry-After': '30' } });
    };
    server.use(
      http.post(`${API_BASE}/users/me/smart-return/today/:answer`, refused),
      http.put(`${API_BASE}/users/me/smart-return/settings`, refused),
    );
    const { unmount } = renderCard();
    const user = userEvent.setup();
    for (const name of press) await user.click(await screen.findByRole('button', { name }));
    await waitFor(() => expect(runtime.queryClient.isMutating()).toBe(1));

    unmount();
    release();

    await waitFor(() =>
      expect(showError).toHaveBeenCalledExactlyOnceWith(
        `Smart Return: ${says.replace(' Please try again.', '')} Too many attempts. Wait 30 seconds before trying again.`,
      ),
    );
  });
});

describe('SmartReturnCard home area', () => {
  async function openSettings() {
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Smart Return settings' }));
    return user;
  }

  it('shows the new place as the saved area after "Change" and a pick', async () => {
    useSmartReturnServer();
    renderCard();
    const user = await openSettings();

    expect(screen.getByText('Konak')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.type(await screen.findByLabelText('Home area'), 'Alsancak');
    await user.click(await screen.findByRole('option', { name: /Alsancak/ }));

    expect(await screen.findByText('Konak, İzmir')).toBeInTheDocument();
    expect(screen.queryByLabelText('Home area')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus());
  });

  it.each([
    ['elsewhere', alsancak],
    ['straight north of the saved one', { ...alsancak, lng: configured.homeLongitude! }],
    ['straight east of the saved one', { ...alsancak, lat: configured.homeLatitude! }],
  ])('calls a picked area %s saved only once the server has it', async (_name, place) => {
    useSmartReturnServer();
    server.use(
      http.get(`${API_BASE}/geocoding/search`, () => HttpResponse.json({ results: [place] })),
      http.put(`${API_BASE}/users/me/smart-return/settings`, async ({ request }) =>
        HttpResponse.json({ ...configured, ...((await request.json()) as Partial<SmartReturnSettings>) }),
      ),
    );
    renderCard();
    const user = await openSettings();
    expect(screen.getByText('Saved')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Change' }));
    await user.type(await screen.findByLabelText('Home area'), 'Alsancak');
    await user.click(await screen.findByRole('option', { name: /Alsancak/ }));
    expect(await screen.findByText('Not saved yet')).toBeInTheDocument();
    expect(screen.queryByText('Saved')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(screen.queryByText('Not saved yet')).not.toBeInTheDocument();
  });

  it('shows the error of a field inside the closed "Advanced" part, with the focus on it', async () => {
    useSmartReturnServer();
    renderCard();
    const user = await openSettings();
    const advanced = screen.getByRole('button', { name: 'Advanced' });

    await user.click(advanced);
    await user.clear(screen.getByLabelText(/How early should we check/));
    await user.type(screen.getByLabelText(/How early should we check/), '200');
    await user.click(advanced);
    expect(screen.queryByLabelText(/How early should we check/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Lead time must be at most');
    expect(screen.getByLabelText(/How early should we check/)).toHaveFocus();
    expect(advanced).toHaveAttribute('aria-expanded', 'true');
  });

  it('leaves the "Advanced" part closed when the error is elsewhere', async () => {
    useSmartReturnServer({
      ...configured,
      enabled: false,
      homeLatitude: null,
      homeLongitude: null,
      homeLabel: null,
    });
    renderCard();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Enable Smart Return' }));

    await user.click(screen.getByRole('button', { name: 'Turn on Smart Return' }));

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute('aria-expanded', 'false');
  });

  // Two changes under way at once: the server may handle the first one last, and a deleted home would be stored again
  // after the page has said that it is gone.
  describe('while another change of the settings is on its way', () => {
    /** Leaves every change without an answer until `answer` is called. */
    function useUnansweredSettings(settings: SmartReturnSettings) {
      const sent: object[] = [];
      let answer!: () => void;
      const answered = new Promise<void>((resolve) => (answer = resolve));
      useSmartReturnServer(settings);
      server.use(
        http.put(`${API_BASE}/users/me/smart-return/settings`, async ({ request }) => {
          sent.push((await request.json()) as object);
          await answered;
          return HttpResponse.json(settings);
        }),
      );
      renderCard();
      return { sent, answer };
    }
    const button = (name: string) => screen.getByRole('button', { name });

    it.each([
      { view: 'the settings', settings: configured, open: 'Smart Return settings', save: 'Save changes' },
      {
        view: 'the setup',
        settings: { ...configured, enabled: false },
        open: 'Enable Smart Return',
        save: 'Turn on Smart Return',
      },
    ])('offers no deletion of the home beside a save in $view', async ({ settings, open, save }) => {
      const { sent, answer } = useUnansweredSettings(settings);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: open }));
      await user.click(button(save));
      await waitFor(() => expect(sent).toHaveLength(1));

      await user.click(button('Delete saved home area'));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(button('Delete saved home area')).toHaveAttribute('aria-busy', 'true');

      answer();
      await waitFor(() => expect(button('Delete saved home area')).not.toHaveAttribute('aria-busy'));
      await user.click(button('Delete saved home area'));
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    it('sends no save beside a deletion of the home', async () => {
      const { sent } = useUnansweredSettings(configured);
      const user = await openSettings();
      await user.click(button('Delete saved home area'));
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
      await waitFor(() => expect(sent).toHaveLength(1));

      await user.click(button('Save changes'));
      await user.click(button('Turn off Smart Return'));

      expect(button('Save changes')).toHaveAttribute('aria-busy', 'true');
      expect(sent).toEqual([{ enabled: false, clearHome: true }]);
    });
  });

  it('cancels "Change" and keeps the saved area', async () => {
    useSmartReturnServer();
    renderCard();
    const user = await openSettings();

    await user.click(screen.getByRole('button', { name: 'Change' }));
    await waitFor(() => expect(screen.getByLabelText('Home area')).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('Home area')).not.toBeInTheDocument();
    expect(screen.getByText('Konak')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus());
  });
});
