import { screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import type { IndexHtmlTransformContext, ResolvedConfig } from 'vite';
import { describe, expect, it, vi } from 'vitest';
import { PublicExplorePage } from '@/pages/PublicExplorePage';
import { API_BASE, server } from '@/test/server';
import { renderWithProviders } from '@/test/utils';
import { exploreListAddress, exploreListPlugin } from '../vite-plugins/exploreList';

vi.mock('@/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/config/env')>();
  return {
    ...actual,
    frontendConfig: {
      ...actual.frontendConfig,
      features: { ...actual.frontendConfig.features, publicExplore: true },
    },
  };
});
vi.mock('@/components/map/NearbySpotsMap', () => ({ NearbySpotsMap: () => <div>Map</div> }));

/** The tags that the build adds to a page of a build with these settings. */
function tagsOf(path: string, env: Record<string, unknown>) {
  const plugin = exploreListPlugin();
  (plugin.configResolved as (config: ResolvedConfig) => void)({ env } as unknown as ResolvedConfig);
  const transform = plugin.transformIndexHtml as (html: string, context: IndexHtmlTransformContext) => unknown[];
  return transform('', { path } as IndexHtmlTransformContext);
}

const RELEASE = { VITE_PUBLIC_EXPLORE_ENABLED: 'true', VITE_API_BASE_URL: 'https://app.parkio.dev/api/v1' };

describe('the first list of car parks on Explore, asked for by the page itself', () => {
  it('has the address of the first request that the app makes', async () => {
    const asked: string[] = [];
    server.use(
      http.get(`${API_BASE}/public/explore/facilities`, ({ request }) => {
        asked.push(request.url);
        return HttpResponse.json({
          facilities: [],
          municipalTotalInScope: 0,
          municipalHiddenCount: 0,
          communitySpotCountInScope: null,
        });
      }),
    );

    renderWithProviders(<PublicExplorePage />, { initialEntries: ['/explore?from=share&lat=41&lng=29'] });

    expect(await screen.findByTestId('public-explore-product')).toBeInTheDocument();
    await waitFor(() => expect(asked).not.toHaveLength(0));
    // Another address would be asked for twice: the browser then has an answer that nobody takes.
    expect(asked[0]).toBe(exploreListAddress(API_BASE));
  });

  it('is preloaded by the Explore page of a release, as a request without cookies', () => {
    expect(tagsOf('/explore/index.html', RELEASE)).toEqual([
      {
        tag: 'link',
        attrs: {
          rel: 'preload',
          as: 'fetch',
          crossorigin: true,
          href: 'https://app.parkio.dev/api/v1/public/explore/facilities?lat=38.4237&lng=27.1428&radiusMeters=5000&limit=6',
        },
        injectTo: 'head-prepend',
      },
    ]);
  });

  it.each([
    ['another page', '/index.html', RELEASE],
    ['a build without public Explore', '/explore/index.html', { ...RELEASE, VITE_PUBLIC_EXPLORE_ENABLED: 'false' }],
    ['a build without an API address', '/explore/index.html', { ...RELEASE, VITE_API_BASE_URL: '' }],
  ])('is not preloaded by %s', (_page, path, env) => {
    expect(tagsOf(path, env)).toEqual([]);
  });

  it('keeps one slash between the API address and the path', () => {
    expect(exploreListAddress('https://app.parkio.dev/api/v1/')).toBe(exploreListAddress('https://app.parkio.dev/api/v1'));
  });
});
