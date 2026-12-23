import type { GeocodeResult, SmartReturnSettings } from '@parkio/types';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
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
    expect(screen.getByLabelText('Expected return time')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('Expected return time')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Not by car' })).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Home area')).not.toBeInTheDocument();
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

  it('cancels "Change" and keeps the saved area', async () => {
    useSmartReturnServer();
    renderCard();
    const user = await openSettings();

    await user.click(screen.getByRole('button', { name: 'Change' }));
    expect(await screen.findByLabelText('Home area')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.queryByLabelText('Home area')).not.toBeInTheDocument();
    expect(screen.getByText('Konak')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change' })).toHaveFocus();
  });
});
