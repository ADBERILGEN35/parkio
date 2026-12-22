import type { SmartReturnSettings } from '@parkio/types';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { http, HttpResponse } from 'msw';
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import type { WebAppRuntime } from '@/app/runtime';
import { meKeys, placesKeys } from '@/data/keys';
import { createWebQueryClient } from '@/providers/query-client';
import { API_BASE, apiErrorBody, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import {
  useCancelSmartReturnTodayMutation,
  useSmartReturnLeftByCarMutation,
  useSmartReturnNotByCarMutation,
  useUpdateSmartReturnSettingsMutation,
} from './useSmartReturnMutations';

const settings = { enabled: true, homeLabel: 'Konak' } as SmartReturnSettings;
const nextAccounts = { enabled: true, homeLabel: 'Bornova' } as SmartReturnSettings;

function LeftByCar() {
  const { mutate } = useSmartReturnLeftByCarMutation();
  return <button onClick={() => mutate({ expectedReturnAt: '2026-12-22T18:30:00.000Z' })}>send</button>;
}
function NotByCar() {
  const { mutate } = useSmartReturnNotByCarMutation();
  return <button onClick={() => mutate(undefined)}>send</button>;
}
function Cancel() {
  const { mutate } = useCancelSmartReturnTodayMutation();
  return <button onClick={() => mutate(undefined)}>send</button>;
}
function Settings() {
  const { mutate } = useUpdateSmartReturnSettingsMutation();
  return <button onClick={() => mutate({ enabled: false })}>send</button>;
}

describe('Smart Return actions and the account that is signed in', () => {
  let runtime: WebAppRuntime;
  beforeEach(() => {
    runtime = createTestAppRuntime();
    signInAs(runtime, ['USER']);
  });
  const cached = () => runtime.queryClient.getQueryData(meKeys.smartReturn());

  /** Presses the action; the answer comes once `release` is called. */
  async function send(Action: () => React.JSX.Element, answer: () => Response = () => HttpResponse.json(settings)) {
    const sent = vi.fn();
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.all(`${API_BASE}/users/me/smart-return/*`, async () => {
        sent();
        await released;
        return answer();
      }),
    );
    renderWithProviders(<Action />, { runtime });
    await userEvent.setup().click(screen.getByRole('button', { name: 'send' }));
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    return release;
  }

  it.each([
    ['plan', LeftByCar],
    ['not by car', NotByCar],
    ['cancel', Cancel],
    ['settings', Settings],
  ])('puts the answer in the cache of its own account only: %s', async (_action, Action) => {
    const release = await send(Action);
    runtime.queryClient.setQueryData(placesKeys.saved(), { items: [] });
    act(() => {
      runtime.authStore.getState().setSession('other-access-token', {
        id: '0f4af9c8-92db-49b1-bb3e-e1e09f727c91',
        email: 'other@parkio.dev',
        status: 'ACTIVE',
        roles: ['USER'],
      });
      runtime.queryClient.setQueryData(meKeys.smartReturn(), nextAccounts);
    });

    release();
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(cached()).toEqual(nextAccounts);
    expect(runtime.queryClient.getQueryState(placesKeys.saved())?.isInvalidated).toBe(false);
  });

  it.each([
    ['plan', LeftByCar],
    ['not by car', NotByCar],
    ['cancel', Cancel],
    ['settings', Settings],
  ])('puts the answer in the cache while its account is signed in: %s', async (_action, Action) => {
    (await send(Action))();

    await waitFor(() => expect(cached()).toEqual(settings));
  });

  it("keeps the query client's own report of a refusal", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    onTestFinished(() => warn.mockRestore());
    runtime = createTestAppRuntime(createWebQueryClient());
    signInAs(runtime, ['USER']);
    const release = await send(NotByCar, () =>
      HttpResponse.json(apiErrorBody('FORBIDDEN', 'No.'), { status: 403 }),
    );

    release();

    await waitFor(() => expect(warn).toHaveBeenCalledWith('[auth] Forbidden', expect.anything()));
  });
});
