import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, signInAs } from '@/test/utils';
import type { WebAppRuntime } from './runtime';
import type { ParkioSdk } from './sdk';

const FILE = '/assets/sdkOnDemand-test.js';
const failedImport = (address: string) =>
  new TypeError(`Failed to fetch dynamically imported module: ${address}`);

/** Whether the server answers, and the new addresses it was asked for. */
const file = vi.hoisted(() => ({ served: false, asked: [] as string[] }));

// The clients' file as Chromium has it after one failed request: its own address fails for the life
// of the page, whatever the server does by then.
vi.mock('./sdkOnDemand', () => {
  throw failedImport(FILE);
});

vi.mock('@/lib/importAgain', async (importOriginal) => {
  const { importAgain } = await importOriginal<typeof import('@/lib/importAgain')>();
  return {
    importAgain: (load: () => Promise<unknown>) =>
      importAgain(load, async (address) => {
        file.asked.push(address);
        if (!file.served) throw failedImport(address);
        return vi.importActual('./sdkOnDemand');
      }),
  };
});

let runtime: WebAppRuntime;

beforeEach(() => {
  Object.assign(file, { served: false, asked: [] });
  runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
});

afterEach(() => runtime.dispose());

describe('a client whose file could not be loaded', () => {
  it.each<[string, string, (sdk: ParkioSdk) => Promise<unknown>]>([
    ['moderation', '/moderation/reports/me', (sdk) => sdk.moderationApi.getMyReports()],
    ['administration', '/admin/dashboard', (sdk) => sdk.adminApi.getDashboard()],
    ['analytics', '/analytics/overview', (sdk) => sdk.analyticsApi.getAnalyticsOverview()],
    ['appeal', '/moderation/cases/me', (sdk) => sdk.appealApi.getCasesAboutMe('appeal-token-1')],
  ])('answers the next call once the server has the file: %s', async (_client, path, call) => {
    server.use(http.get(`${API_BASE}${path}`, () => HttpResponse.json([])));
    await expect(call(runtime.sdk)).rejects.toThrow();

    file.served = true;
    await expect(call(runtime.sdk)).resolves.toEqual([]);

    expect(file.asked.map((address) => address.replace(/\d+$/, 'N'))).toEqual([
      `${FILE}?again=N`,
      `${FILE}?again=N`,
    ]);
    expect(new Set(file.asked).size).toBe(2);
  });
});
