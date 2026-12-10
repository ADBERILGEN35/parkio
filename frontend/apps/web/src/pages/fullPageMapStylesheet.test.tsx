import { fireEvent, screen } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withFailedStylesheets } from '@/lib/chunkReload';
import { API_BASE, server } from '@/test/server';
import { createTestAppRuntime, renderWithProviders, signInAs } from '@/test/utils';
import { MapPage } from './MapPage';
import { PublicExplorePage } from './PublicExplorePage';

vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>();
  return {
    ...actual,
    frontendConfig: {
      ...actual.frontendConfig,
      features: { ...actual.frontendConfig.features, publicExplore: true },
      registrationModeBootstrap: 'CLOSED',
    },
  };
});

// MapLibre cannot draw in jsdom: the stub stands for the page's map, loaded as the page loads it.
vi.mock('@/components/map/NearbySpotsMap', () => ({
  NearbySpotsMap: () => <div data-testid="full-page-map" />,
}));

const MAP_CSS = 'http://localhost:3000/assets/maplibre-gl-test.css';

/**
 * What a small map leaves behind when its stylesheet cannot be fetched (the spot page's map, say):
 * Vite's failed link in the page, and the failure that the small map's import reported.
 */
async function failSmallMapStylesheet() {
  const failed = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: MAP_CSS });
  document.head.append(failed);
  const smallMap = withFailedStylesheets(() => Promise.reject(new Error(`Unable to preload CSS for ${MAP_CSS}`)));
  await smallMap().catch(() => undefined);
  return failed;
}

function stylesheetRequest() {
  return [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].find(
    (link) => link.href === MAP_CSS,
  );
}

function renderMapPage() {
  const runtime = createTestAppRuntime();
  signInAs(runtime, ['USER']);
  return renderWithProviders(<MapPage />, { runtime });
}

function renderExplore() {
  return renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore'] });
}

/**
 * WMAP-30: Vite asks for a chunk's stylesheet once per page. After a small map's stylesheet failed,
 * the map page and Explore imported their map without it and drew it unstyled, its pins outside it.
 */
describe('a full-page map after a map stylesheet failed', () => {
  const originalGeolocation = navigator.geolocation;

  beforeEach(() => {
    // No location: both pages show their map at the fallback centre, without waiting for an answer.
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: undefined });
    server.use(
      http.get(`${API_BASE}/auth/registration-mode`, () => HttpResponse.json({ mode: 'CLOSED' })),
      http.get(`${API_BASE}/public/explore/facilities`, () =>
        HttpResponse.json({
          facilities: [],
          municipalTotalInScope: 0,
          municipalHiddenCount: 0,
          communitySpotCountInScope: null,
        }),
      ),
      http.get(`${API_BASE}/notifications/me`, () => HttpResponse.json([])),
      http.get(`${API_BASE}/users/me/vehicle`, () => HttpResponse.json({ vehicleType: 'SEDAN', plate: '35PK123' })),
      http.get(`${API_BASE}/parking/sessions/active`, () => new HttpResponse(null, { status: 204 })),
      http.get(`${API_BASE}/parking/sessions/lifecycle-config`, () =>
        HttpResponse.json({
          confirmAfterMs: 86_400_000,
          reminder2AfterMs: 172_800_000,
          autoCompleteAfterMs: 259_200_000,
          confirmAfter: 'PT24H',
          reminder2After: 'PT48H',
          autoCompleteAfter: 'PT72H',
          remindersEnabled: true,
          autoCompleteEnabled: true,
        }),
      ),
    );
  });

  afterEach(async () => {
    Object.defineProperty(navigator, 'geolocation', { configurable: true, value: originalGeolocation });
    // The failures are kept for the page's life, and the pages' imports share them. Whatever a case
    // left failed or unanswered is answered now, so a failing case does not hold up the next one.
    const answered = withFailedStylesheets(() => Promise.resolve())();
    document.head.querySelectorAll('link').forEach((link) => fireEvent.load(link));
    await answered;
    document.head.querySelectorAll('link').forEach((link) => link.remove());
  });

  it.each([
    ['the map page', renderMapPage],
    ['Explore', renderExplore],
  ])('%s asks for the stylesheet again and draws its map only with it', async (_page, renderPage) => {
    const failed = await failSmallMapStylesheet();

    renderPage();

    // The request is made again, with a copy of the link that failed.
    await vi.waitFor(() => expect(failed.isConnected).toBe(false));
    const request = stylesheetRequest();
    expect(request).toBeDefined();
    expect(screen.queryByTestId('full-page-map')).toBeNull();

    fireEvent.load(request!);
    expect(await screen.findByTestId('full-page-map')).toBeInTheDocument();
  });
});
